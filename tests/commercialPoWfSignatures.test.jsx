/**
 * Commercial → PO/WO Management → Signatures section: signature fetching, display, the Sign button,
 * locking and sequencing on screen. Server-side rules are executed in tests/commercialPoWfWorkflow.db.test.js.
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, beforeEach } from "vitest";

const apiMock = vi.hoisted(() => ({ fetchApiWithAuth: vi.fn() }));
vi.mock("../src/lib/apiBase", () => apiMock);
vi.mock("../src/lib/supabase", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("../src/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const { PO_WF_STAGES, fetchPoWfSignature } = await import("../src/pages/sales/poWorkflow/poWfApi.js");
const { SignatureBox, SignatureImage, boxAction } = await import("../src/pages/sales/poWorkflow/PoWoSignaturePanel.jsx");

const ME = "u-me";
const assignees = (mine = null, overrides = {}) => ({
  COMMERCIAL_MANAGER: { employee_code: "E003", employee_name: "Manager Person", is_me: mine === "COMMERCIAL_MANAGER", has_signature: true },
  COMMERCIAL_HOD: { employee_code: "E004", employee_name: "HOD Person", is_me: mine === "COMMERCIAL_HOD", has_signature: true },
  FINANCE: { employee_code: "E005", employee_name: "Finance Person", is_me: mine === "FINANCE", has_signature: true },
  ...overrides,
});
const signed = (slot, by, code) => ({
  signed_by: by, employee_code: code, signed_at: "2026-12-14T10:00:00Z", round: 1, signed_user_id: `u-${code}`, has_signature: true, remarks: null,
});
const pendingAt = (stage, mine, extra = {}) => ({
  exists: true, eligible: true, in_workflow: true, status: "pending", current_stage: stage, round: 1,
  can_commercial: true, is_finance_user: mine === "FINANCE", my_signature_available: true,
  assignees: assignees(mine), signoff: { CREATOR: signed("CREATOR", "Creator Person", "E001") }, ...extra,
});
const renderBox = (state, slot) => {
  const i = PO_WF_STAGES.findIndex((s) => s.slot === slot);
  return renderToStaticMarkup(
    <SignatureBox index={i} stage={PO_WF_STAGES[i]} state={state} poId="po-1" action={boxAction(state, slot)} onAct={() => {}} busy={false} />,
  );
};
const signButton = (html) => html.match(/<button[^>]*data-action="sign"[^>]*>([\s\S]*?)<\/button>/);

describe("fetching signatures through the server route", () => {
  beforeEach(() => apiMock.fetchApiWithAuth.mockReset());

  it("asks for one stage's captured signature by PO/WO and stage", async () => {
    apiMock.fetchApiWithAuth.mockResolvedValue({ ok: true, status: 200, data: { url: "https://r2/sig-E003.png" } });
    await expect(fetchPoWfSignature({ poId: "po-1", slot: "COMMERCIAL_MANAGER" })).resolves.toEqual({ status: "ok", url: "https://r2/sig-E003.png" });
    const [path, opts] = apiMock.fetchApiWithAuth.mock.calls[0];
    expect(path).toBe("/api/commercial/po-wo/signature-file");
    expect(JSON.parse(opts.body)).toEqual({ poId: "po-1", slot: "COMMERCIAL_MANAGER" });
  });

  it("asks for the signed-in user's own signature for the preview", async () => {
    apiMock.fetchApiWithAuth.mockResolvedValue({ ok: true, status: 200, data: { url: "https://r2/me.png" } });
    await fetchPoWfSignature({ mine: true });
    expect(JSON.parse(apiMock.fetchApiWithAuth.mock.calls[0][1].body)).toEqual({ mine: true });
  });

  it("reports 'none' when no signature is on file and 'error' on other failures — never a substitute", async () => {
    apiMock.fetchApiWithAuth.mockResolvedValueOnce({ ok: false, status: 404, data: { code: "NO_SIGNATURE" } });
    await expect(fetchPoWfSignature({ poId: "po-1", slot: "FINANCE" })).resolves.toEqual({ status: "none" });
    apiMock.fetchApiWithAuth.mockResolvedValueOnce({ ok: false, status: 403, data: { error: "You do not have access" } });
    await expect(fetchPoWfSignature({ poId: "po-1", slot: "FINANCE" })).resolves.toEqual({ status: "error", message: "You do not have access" });
    apiMock.fetchApiWithAuth.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchPoWfSignature({ poId: "po-1", slot: "FINANCE" })).resolves.toMatchObject({ status: "error" });
  });

  it("does not call the server for an unspecified stage", async () => {
    await expect(fetchPoWfSignature({ poId: "po-1" })).resolves.toEqual({ status: "none" });
    expect(apiMock.fetchApiWithAuth).not.toHaveBeenCalled();
  });
});

describe("showing signatures", () => {
  it("shows the signature image when it loads", () => {
    const html = renderToStaticMarkup(<SignatureImage result={{ status: "ok", url: "https://r2/sig.png" }} alt="Signature of Manager Person" />);
    expect(html).toContain('src="https://r2/sig.png"');
    expect(html).toContain('alt="Signature of Manager Person"');
  });

  it("shows a clear note, not an image, when no signature is on file or it fails to load", () => {
    const none = renderToStaticMarkup(<SignatureImage result={{ status: "none" }} alt="x" />);
    expect(none).toContain("No digital signature on file");
    expect(none).not.toContain("<img");
    const failed = renderToStaticMarkup(<SignatureImage result={{ status: "error", message: "x" }} alt="x" />);
    expect(failed).toContain("Signature image could not be loaded");
    expect(failed).not.toContain("<img");
  });

  it("a signed box shows its own signer, code and timestamp, and loads that stage's signature", () => {
    const state = pendingAt("COMMERCIAL_HOD", null, {
      signoff: { CREATOR: signed("CREATOR", "Creator Person", "E001"), COMMERCIAL_MANAGER: signed("COMMERCIAL_MANAGER", "Manager Person", "E003") },
    });
    const html = renderBox(state, "COMMERCIAL_MANAGER");
    expect(html).toContain("Manager Person (E003)");
    expect(html).toContain("Signed");
    expect(html).toContain('data-signature="loading"'); // fetch starts for this stage only
    expect(html).not.toContain('data-action="sign"');
  });

  it("a signed box whose signature was not valid says so instead of showing an image", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", null, {
      signoff: { CREATOR: { ...signed("CREATOR", "Creator Person", "E001"), has_signature: false } },
    });
    const html = renderBox(state, "CREATOR");
    expect(html).toContain("No valid digital signature was on file when signed");
    expect(html).not.toContain("<img");
  });

  it("flags an assigned approver who has no signature on file", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", null, {
      assignees: assignees(null, { COMMERCIAL_HOD: { employee_code: "E004", employee_name: "HOD Person", is_me: false, has_signature: false } }),
    });
    expect(renderBox(state, "COMMERCIAL_HOD")).toContain("No digital signature on file for HOD Person");
  });
});

describe("Sign button, locking and sequencing", () => {
  it("only the current stage's assigned approver gets an enabled Sign button", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", "COMMERCIAL_MANAGER");
    const html = renderBox(state, "COMMERCIAL_MANAGER");
    const btn = signButton(html);
    expect(btn).not.toBeNull();
    expect(btn[0]).not.toMatch(/disabled=""/);
    expect(btn[1]).toContain("Sign");
    expect(html).toContain("Return");
  });

  it("future stages are greyed out, locked and have no Sign button", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", "COMMERCIAL_MANAGER");
    for (const slot of ["COMMERCIAL_HOD", "FINANCE"]) {
      const html = renderBox(state, slot);
      expect(html).toContain('aria-disabled="true"');
      expect(html).toContain("Locked until the previous stage signs");
      expect(signButton(html)).toBeNull();
    }
  });

  it("an approver assigned to a later stage cannot sign early", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", "COMMERCIAL_HOD");
    expect(boxAction(state, "COMMERCIAL_HOD")).toBeNull();
    expect(boxAction(state, "COMMERCIAL_MANAGER")).toBeNull();
    expect(signButton(renderBox(state, "COMMERCIAL_HOD"))).toBeNull();
  });

  it("someone who is not assigned sees the open stage as awaiting the assigned approver", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", null);
    const html = renderBox(state, "COMMERCIAL_MANAGER");
    expect(signButton(html)).toBeNull();
    expect(html).toContain("Awaiting the assigned approver");
  });

  it("a signed stage cannot be signed again", () => {
    const state = pendingAt("COMMERCIAL_HOD", "COMMERCIAL_MANAGER", {
      signoff: { CREATOR: signed("CREATOR", "C", "E001"), COMMERCIAL_MANAGER: signed("COMMERCIAL_MANAGER", "M", "E003") },
    });
    expect(boxAction(state, "COMMERCIAL_MANAGER")).toBeNull();
    expect(signButton(renderBox(state, "COMMERCIAL_MANAGER"))).toBeNull();
  });

  it("Sign is disabled with a clear message when the approver's own signature is not on file", () => {
    const state = pendingAt("COMMERCIAL_MANAGER", "COMMERCIAL_MANAGER", { my_signature_available: false });
    const html = renderBox(state, "COMMERCIAL_MANAGER");
    expect(signButton(html)[0]).toMatch(/disabled=""/);
    expect(html).toContain("Your digital signature is not on file");
  });

  it("follows Creator → Commercial Manager → Commercial HOD → Finance", () => {
    expect(PO_WF_STAGES.map((s) => s.slot)).toEqual(["CREATOR", "COMMERCIAL_MANAGER", "COMMERCIAL_HOD", "FINANCE"]);
    const notSubmitted = { exists: true, eligible: true, in_workflow: false, status: "not_submitted", current_stage: "CREATOR", round: 0, can_commercial: true, assignees: assignees() };
    expect(boxAction(notSubmitted, "CREATOR")).toBe("submit");
    expect(boxAction(pendingAt("COMMERCIAL_MANAGER", "COMMERCIAL_MANAGER"), "COMMERCIAL_MANAGER")).toBe("approve");
    expect(boxAction(pendingAt("COMMERCIAL_HOD", "COMMERCIAL_HOD"), "COMMERCIAL_HOD")).toBe("approve");
    expect(boxAction(pendingAt("FINANCE", "FINANCE"), "FINANCE")).toBe("finance");
    const approved = { ...pendingAt("FINANCE", "FINANCE"), status: "approved" };
    for (const s of PO_WF_STAGES) expect(boxAction(approved, s.slot)).toBeNull();
  });

  it("Finance signs from the same section with a Sign button", () => {
    const html = renderBox(pendingAt("FINANCE", "FINANCE"), "FINANCE");
    expect(signButton(html)[1]).toContain("Sign");
  });

  it("the creator signs while submitting; a returned PO/WO is signed again only by its original creator", () => {
    const notSubmitted = { exists: true, eligible: true, in_workflow: false, status: "not_submitted", current_stage: "CREATOR", round: 0, can_commercial: true, my_signature_available: true, assignees: assignees() };
    expect(signButton(renderBox(notSubmitted, "CREATOR"))[1]).toContain("Sign &amp; submit");
    const returned = { ...notSubmitted, in_workflow: true, status: "returned", round: 1, is_submitter: false };
    expect(boxAction(returned, "CREATOR")).toBeNull();
    expect(signButton(renderBox({ ...returned, is_submitter: true }, "CREATOR"))[1]).toContain("Sign &amp; resubmit");
  });
});

describe("server route serves only the signer's own Indus One file", () => {
  it("checks access through the RPCs and the signature/{employee code}/ folder", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("server/index.js", "utf8").replace(/\r\n/g, "\n");
    const route = src.slice(src.indexOf("app.post('/api/commercial/po-wo/signature-file'"), src.indexOf("const OC_SIGNATURE_DEPARTMENTS"));
    expect(route).toContain("requireAuth");
    expect(route).toContain("userDb.rpc('cm_po_wf_my_signature_file')");
    expect(route).toContain("userDb.rpc('cm_po_wf_signature_file', { p_po_id: poId, p_slot: slot })");
    expect(route).toContain("objectKey.startsWith(`signature/${employeeCode}/`)");
    expect(route).toContain("code: 'NO_SIGNATURE'");
  });
});
