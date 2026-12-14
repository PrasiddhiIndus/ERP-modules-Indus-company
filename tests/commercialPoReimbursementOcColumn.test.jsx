/**
 * Commercial → Contract Management → Add PO → Reimbursement (multi-select) and
 * PO/WO Management → OC No. column (OC No. / "Awaiting OC" + separate approval badge).
 */
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("../src/lib/apiBase", () => ({ fetchApiWithAuth: vi.fn() }));

const R = await import("../src/utils/poReimbursement.js");
const { default: ReimbursementMultiSelect } = await import("../src/components/commercial/ReimbursementMultiSelect.jsx");
const { CommercialOcNoCell, OC_AWAITING_TEXT, commercialOcApprovalBadge } = await import("../src/pages/sales/poWorkflow/CommercialOcNoCell.jsx");

const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const FORM = read("src/pages/sales/POEntry.jsx");
const API = read("src/services/billingApi.js");

describe("Reimbursement: stored values and existing POs", () => {
  it("keeps every existing option, in the same order", () => {
    expect(R.PO_REIMBURSEMENT_OPTIONS.map((o) => o.value)).toEqual([
      "gratuity", "bonus", "nh_ph", "arrears", "pf_esic", "accommodation", "transportation", "other",
    ]);
  });

  it("an existing PO with one saved option loads as that single option and saves back unchanged", () => {
    for (const code of R.PO_REIMBURSEMENT_OPTIONS.map((o) => o.value)) {
      expect(R.parsePoReimbursementTypes(code)).toEqual([code]);
      expect(R.serializePoReimbursementTypes(R.parsePoReimbursementTypes(code))).toBe(code);
    }
  });

  it("a PO without reimbursement loads empty and saves null", () => {
    for (const raw of [null, undefined, "", "  ", []]) {
      expect(R.parsePoReimbursementTypes(raw)).toEqual([]);
      expect(R.serializePoReimbursementTypes(raw)).toBeNull();
    }
  });

  it("several options save as comma-separated codes in option order and load back the same", () => {
    const saved = R.serializePoReimbursementTypes(["other", "bonus", "gratuity", "bonus"]);
    expect(saved).toBe("gratuity,bonus,other");
    expect(R.parsePoReimbursementTypes(saved)).toEqual(["gratuity", "bonus", "other"]);
    expect(R.parsePoReimbursementTypes(" bonus , nh_ph ")).toEqual(["bonus", "nh_ph"]);
  });

  it("unknown codes already saved are kept, not dropped, on edit", () => {
    expect(R.parsePoReimbursementTypes("legacy_x,bonus")).toEqual(["bonus", "legacy_x"]);
    expect(R.serializePoReimbursementTypes("legacy_x,bonus")).toBe("bonus,legacy_x");
  });

  it("select and deselect", () => {
    let v = [];
    v = R.togglePoReimbursementType(v, "pf_esic");
    v = R.togglePoReimbursementType(v, "gratuity");
    expect(v).toEqual(["gratuity", "pf_esic"]);
    v = R.togglePoReimbursementType(v, "pf_esic");
    expect(v).toEqual(["gratuity"]);
    v = R.togglePoReimbursementType(v, "gratuity");
    expect(v).toEqual([]);
  });

  it("labels: single, several, and Other with its text", () => {
    expect(R.poReimbursementLabel("bonus")).toBe("Bonus");
    expect(R.poReimbursementLabel("gratuity,nh_ph,other", "Uniform")).toBe("Gratuity, NH/PH, Other — Uniform");
    expect(R.poReimbursementLabel("other", "")).toBe("Other");
    expect(R.poReimbursementLabel("")).toBe("");
    expect(R.poReimbursementHasOther("bonus,other")).toBe(true);
    expect(R.poReimbursementHasOther("bonus")).toBe(false);
  });
});

describe("Reimbursement: form control", () => {
  it("shows the selected options as removable chips", () => {
    const html = renderToStaticMarkup(<ReimbursementMultiSelect id="r" value={["bonus", "gratuity"]} onChange={() => {}} />);
    expect(html).toContain("2 selected");
    expect(html).toContain("Remove Gratuity");
    expect(html).toContain("Remove Bonus");
    expect(html.indexOf("Gratuity")).toBeLessThan(html.indexOf("Bonus"));
  });

  it("reads a legacy single stored value and an empty value", () => {
    expect(renderToStaticMarkup(<ReimbursementMultiSelect id="r" value="nh_ph" onChange={() => {}} />)).toContain("Remove NH/PH");
    const empty = renderToStaticMarkup(<ReimbursementMultiSelect id="r" value={[]} onChange={() => {}} />);
    expect(empty).toContain(">Select<");
    expect(empty).not.toContain("Remove ");
  });

  it("is wired into Add / Edit PO: loads, saves and keeps Other text only while Other is selected", () => {
    expect(FORM).toContain("<ReimbursementMultiSelect\n                      id=\"sales-po-reimbursement\"");
    expect(FORM).toContain("reimbursementType: parsePoReimbursementTypes(po.reimbursementType ?? po.reimbursement_type),");
    expect(FORM).toContain("reimbursementType: serializePoReimbursementTypes(formData.reimbursementType),");
    expect(FORM).toContain("{poReimbursementHasOther(formData.reimbursementType) ? (");
    expect(FORM).toContain("reimbursementOther: poReimbursementHasOther(next) ? p.reimbursementOther : '',");
    expect(FORM).not.toMatch(/<select\s+id="sales-po-reimbursement"/);
  });

  it("the save payload writes the list to the existing column and keeps Other text with a multi-selection", () => {
    expect(API).toContain("? serializePoReimbursementTypes(po.reimbursementType ?? po.reimbursement_type)");
    expect(API).toContain("? poReimbursementHasOther(po.reimbursementType ?? po.reimbursement_type)");
    expect(API).not.toMatch(/reimbursement_type \|\| ''\)\.trim\(\) === 'other'/);
    expect(API).toContain("reimbursementType: raw.reimbursement_type ?? null,");
  });
});

describe("OC No. column", () => {
  const cell = (props) => renderToStaticMarkup(<CommercialOcNoCell {...props} />);

  it("shows the Finance OC No. with a separate Approved badge", () => {
    const html = cell({ ocNo: "IFSPL-MANP-OC-26/27-00042", wf: { status: "approved", current_stage: "FINANCE" }, approvalStatus: "approved" });
    expect(html).toMatch(/data-oc-no="">IFSPL-MANP-OC-26\/27-00042</);
    expect(html).toContain('data-oc-status="approved"');
    expect(html).toContain(">Approved<");
    expect(html).not.toContain(OC_AWAITING_TEXT);
  });

  it("shows 'Awaiting OC' and a Pending badge (stage in the tooltip) while in approval", () => {
    const html = cell({ ocNo: "", wf: { status: "pending", current_stage: "COMMERCIAL_HOD" }, approvalStatus: "sent_for_approval" });
    expect(html).toContain(`data-oc-no="awaiting">${OC_AWAITING_TEXT}<`);
    expect(html).toContain('data-oc-status="pending"');
    expect(html).toContain('title="Awaiting Commercial HOD signature"');
    // The status is no longer squeezed into the OC No. text.
    expect(html).not.toContain("Pending approval ·");
  });

  it("returned PO/WOs show Rejected", () => {
    expect(commercialOcApprovalBadge({ status: "returned", current_stage: "CREATOR" }, "rejected")).toMatchObject({ key: "rejected", label: "Rejected" });
  });

  it("PO/WOs outside the workflow keep their existing approval status and saved OC No.", () => {
    expect(commercialOcApprovalBadge(null, "approved").label).toBe("Approved");
    expect(commercialOcApprovalBadge(null, "rejected").label).toBe("Rejected");
    expect(commercialOcApprovalBadge(null, "sent_for_approval").label).toBe("Pending");
    expect(commercialOcApprovalBadge(null, "draft").label).toBe("Draft");
    expect(commercialOcApprovalBadge(undefined, null).label).toBe("Draft");
    const html = cell({ ocNo: "IFSPL-MANP-OC-25/26-00001", wf: undefined, approvalStatus: "draft" });
    expect(html).toContain("IFSPL-MANP-OC-25/26-00001");
    expect(html).toContain(">Draft<");
  });

  it("the workflow status takes precedence over the stored approval_status", () => {
    expect(commercialOcApprovalBadge({ status: "pending", current_stage: "COMMERCIAL_MANAGER" }, "draft").label).toBe("Pending");
  });

  it("the list uses the cell with the same resolved OC No. as search, sort and View", () => {
    expect(FORM).toContain("<CommercialOcNoCell\n                            ocNo={displayOcNo(po)}\n                            wf={poWfStatusMap[po.id]}\n                            approvalStatus={po.approvalStatus ?? po.approval_status}");
    expect(FORM).toContain("case 'ocNumber': return displayOcNo(po).toLowerCase();");
    expect(FORM).not.toContain("<PoWfStatusChip");
  });
});
