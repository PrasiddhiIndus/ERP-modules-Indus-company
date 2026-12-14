/**
 * Commercial → PO/WO Management approval workflow — static regression guards for the screens and the
 * migration's scope. Behaviour (signatures, routing, rejection, guard, rollback) is executed on Postgres in
 * tests/commercialPoWfWorkflow.db.test.js.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PO_WF_ASSIGNABLE_SLOTS, PO_WF_STAGES } from "../src/pages/sales/poWorkflow/poWfApi";

const root = join(__dirname, "..");
const read = (p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const exists = (p) => existsSync(join(root, p));
const MIGRATION = read("supabase/migrations/20261214200000_commercial_po_oc_approval_workflow.sql");
const SQL = MIGRATION.replace(/--[^\n]*/g, "");
const fnBody = (sql, name) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) return "";
  const open = sql.indexOf("AS $$", start);
  return sql.slice(start, sql.indexOf("$$;", open + 5) + 3);
};

describe("migration scope: additive, nothing dropped, legacy PO At Glance untouched", () => {
  it("drops no table, column or existing function and never rewrites existing rows", () => {
    expect(SQL).not.toMatch(/DROP\s+TABLE/i);
    expect(SQL).not.toMatch(/DROP\s+COLUMN/i);
    expect(SQL).not.toMatch(/DROP\s+FUNCTION/i);
    expect(SQL).not.toMatch(/ALTER\s+TABLE\s+billing\.po_wo/i);
    expect(SQL).not.toMatch(/(UPDATE|DELETE FROM|INSERT INTO)\s+public\.cm_oc_(master|signoff|contacts|po_history)\b/i);
    // The only writes to billing.po_wo are inside the workflow RPC helper (status / Finance OC No.).
    const writes = SQL.match(/UPDATE billing\.po_wo/g) || [];
    expect(writes).toHaveLength(1);
    expect(fnBody(SQL, "cm_po_wf_set_po_fields")).toContain("UPDATE billing.po_wo SET");
  });

  it("does not redefine any PO At Glance function (cm_oc_sign_stage, cm_oc_signoff_stamp, guards)", () => {
    expect(SQL).not.toMatch(/FUNCTION public\.cm_oc_/);
    expect(SQL).not.toMatch(/ON public\.cm_oc_master/);
  });

  it("only touches existing objects through the assignment slot CHECK and a non-raising PO/WO guard", () => {
    expect(SQL).toMatch(/cm_oc_signoff_assignees_slot_check CHECK \(slot IN \(\s*'COMMERCIAL_MANAGER', 'COMMERCIAL_HOD'/);
    const guard = fnBody(SQL, "cm_po_wf_po_wo_guard");
    expect(guard).toContain("IF NOT EXISTS (SELECT 1 FROM public.cm_po_wf w WHERE w.po_id = OLD.id) THEN\n    RETURN NEW;");
    expect(guard).not.toMatch(/RAISE/);
  });

  it("existing PO/WOs are never moved: submit requires go-live, MT line and an explicit creator action", () => {
    const submit = fnBody(SQL, "cm_po_wf_submit");
    expect(submit).toContain("v_po.created_at < v_go_live");
    expect(submit).toContain("cm_po_wf_is_mt_vertical(v_po.vertical)");
    expect(SQL).toMatch(/INSERT INTO public\.cm_po_wf_settings \(id, go_live_at\) VALUES \(true, now\(\)\) ON CONFLICT \(id\) DO NOTHING/);
  });

  it("clients cannot write the workflow tables", () => {
    expect(SQL).toMatch(/REVOKE ALL ON TABLE public\.cm_po_wf_settings, public\.cm_po_wf, public\.cm_po_wf_signoff, public\.cm_po_wf_log,\s+public\.cm_po_wf_notifications FROM PUBLIC, anon, authenticated;/);
    expect(SQL).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*cm_po_wf[^;]*TO authenticated/);
  });

  it("is wrapped in one transaction and ships with a rollback", () => {
    expect(SQL).toMatch(/^\s*BEGIN;/m);
    expect(SQL).toMatch(/^COMMIT;/m);
    expect(exists("supabase/rollbacks/20261214200000_commercial_po_oc_approval_workflow_down.sql")).toBe(true);
  });
});

describe("Add / View PO/WO: signature section", () => {
  const form = read("src/pages/sales/POEntry.jsx");
  const panel = read("src/pages/sales/poWorkflow/PoWoSignaturePanel.jsx");

  it("shows four signatures in order: PO Creator → Commercial Manager → Commercial HOD → Finance", () => {
    expect(PO_WF_STAGES.map((s) => s.slot)).toEqual(["CREATOR", "COMMERCIAL_MANAGER", "COMMERCIAL_HOD", "FINANCE"]);
    expect(PO_WF_ASSIGNABLE_SLOTS.map((s) => s.slot)).toEqual(["COMMERCIAL_MANAGER", "COMMERCIAL_HOD", "FINANCE"]);
    expect(panel).toContain("PO_WF_STAGES.map((stage, i) => (");
  });

  it("is rendered in the Add / Edit form and in View PO/WO", () => {
    expect(form).toContain("<PoWoSignaturePanel\n                key={editId || 'new'}");
    expect(form).toContain("<PoWoSignaturePanel key={`view-${poForView.id}`} poId={poForView.id} />");
  });

  it("locks every box except the current stage for its assigned person", () => {
    expect(panel).toContain("if (!state?.eligible || activeStage(state) !== slot) return null;");
    expect(panel).toContain("if (!state.assignees?.[slot]?.is_me) return null;");
    expect(panel).toContain('aria-disabled={locked}');
    expect(panel).toContain("Locked until the previous stage signs");
  });

  it("Send for Approval saves first, and a pending PO/WO cannot be saved over", () => {
    expect(form).toContain("submitAfterSaveRef.current = true;");
    expect(form).toContain("await submitPoWf(poToSave.id);");
    expect(form).toContain("disabled={savingPo || formWfLocked}");
    expect(form).toContain("formWfState.status === 'pending'");
    expect(panel).toContain("Send for Approval");
  });
});

describe("PO At Glance removed from Commercial; Sign-off Assignment moved to PO/WO Management", () => {
  it("Commercial PO At Glance pages, nav and sub-module are gone; old links redirect", () => {
    for (const f of ["CommercialPoAtGlance.jsx", "CommercialPoForm.jsx", "CommercialPoList.jsx", "CommercialSignatureConfig.jsx", "cmWordExport.js"]) {
      expect(exists(`src/pages/commercial/poAtGlance/${f}`), f).toBe(false);
    }
    const app = read("src/App.jsx");
    expect(app).not.toMatch(/CommercialPoAtGlance|CommercialSignatureConfig/);
    expect(app).toContain('<Route path="commercial/manpower-training/po-at-glance/*" element={<Navigate to="/app/commercial/manpower-training/po-entry" replace />} />');
    expect(read("src/contexts/Layout.jsx")).not.toContain("commercialMt.po-at-glance");
    expect(read("src/config/roles.js")).not.toContain("commercialMt.po-at-glance");
    // Other departments' PO At Glance pages are unchanged.
    expect(app).toContain("commercial/rm-mm-amc-iev/po-at-glance");
  });

  it("Sign-off Assignment is a PO/WO Management tab reusing the existing Commercial assignment records", () => {
    const tabs = read("src/pages/sales/Commercial.jsx");
    expect(tabs).toContain("{ id: 'signoff-assignment', label: 'Sign-off Assignment', component: PoWoSignoffAssignmentTab }");
    expect(read("src/App.jsx")).toContain('path="commercial/manpower-training/po-entry/signoff-assignment"');
    const tab = read("src/pages/sales/poWorkflow/PoWoSignoffAssignmentTab.jsx");
    expect(tab).toContain("...COMMERCIAL_OC_DEPARTMENT");
    expect(tab).toContain("canConfigure={canConfigure}");
    expect(read("src/pages/commercial/poAtGlance/cmOcDepartment.js")).toContain('assignees: "cm_oc_signoff_assignees"');
  });
});

describe("single Finance-owned OC No. in Commercial", () => {
  const form = read("src/pages/sales/POEntry.jsx");
  const fields = read("src/components/commercial/FinanceOcDetails.jsx");

  it("the old editable OC Number input is gone and the Finance fields are read-only", () => {
    expect(form).not.toMatch(/ocNumber:\s*e\.target\.value/);
    expect(form).not.toContain("Enter OC number.");
    expect(fields.match(/label: "OC No\."/g)).toHaveLength(1);
    expect(fields).toContain("readOnly");
    expect(fields).not.toMatch(/onChange/);
    expect(form).toContain("const ocNum = String(storedPoForOc?.ocNumber ?? storedPoForOc?.oc_number ?? '').trim();");
  });

  it("list, View PO/WO, History and Contact Log use the same resolved OC No.", () => {
    expect(form).toContain("ocNo={displayOcNo(po)}");
    expect(form).toContain('label="OC No." value={poForViewOcNo}');
    expect(form).toContain("{displayOcNo(poForHistory) || '–'}");
    expect(read("src/pages/sales/ContactLog.jsx")).toContain("value={displayOcNo(po)}");
  });
});
