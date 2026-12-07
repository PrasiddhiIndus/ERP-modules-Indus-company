import { describe, it, expect } from "vitest";
import {
  buildPoEntryExportData,
  poOverlapsDateRange,
  PO_EXPORT_FLAT_COLUMNS,
  PO_EXPORT_HEADER_COLUMNS,
  PO_EXPORT_LINE_COLUMNS,
} from "../src/pages/commercial-rm-mm-amc-iev/po-entry/poEntryExport.js";

const samplePos = [
  {
    id: "po-1",
    ocNumber: "IFSPL-M&M-OC-26/27-00001",
    poWoNumber: "PO-100",
    vertical: "M&M",
    legalName: "Acme Fire Pvt Ltd",
    vendorCode: "V001",
    siteId: "SITE-1",
    locationName: "Dahej",
    gstin: "24AABCU9603R1ZM",
    gstSupplyType: "intra",
    billingType: "Service",
    totalContractValue: 100000,
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    approvalStatus: "approved",
    ratePerCategory: [
      { description: "AMC visit", hsnSac: "998719", qty: 2, rate: 1500, penalty: 0 },
      { description: "Spare kit", hsnSac: "842410", qty: 1, rate: 5000, materialCode: "SK-1" },
    ],
  },
  {
    id: "po-2",
    ocNumber: "IFSPL-M&M-OC-26/27-00002",
    poWoNumber: "PO-200",
    vertical: "M&M",
    legalName: "Beta Industries",
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    ratePerCategory: [],
  },
];

describe("poEntryExport", () => {
  it("builds PO and line sheets linked by po_id", () => {
    const { poRows, lineRows, flatRows } = buildPoEntryExportData(samplePos);
    expect(poRows).toHaveLength(2);
    expect(lineRows).toHaveLength(2);
    expect(flatRows).toHaveLength(3); // 2 lines for po-1 + 1 empty line for po-2

    expect(poRows[0].oc_number).toBe("IFSPL-M&M-OC-26/27-00001");
    expect(poRows[0].client_legal_name).toBe("Acme Fire Pvt Ltd");
    expect(poRows[0].total_contract_value).toBe(100000);
    expect(poRows[0].line_item_count).toBe(2);

    expect(lineRows[0].po_id).toBe("po-1");
    expect(lineRows[0].line_no).toBe(1);
    expect(lineRows[0].line_amount).toBe(3000);
    expect(lineRows[1].material_code).toBe("SK-1");

    expect(flatRows[0].po_id).toBe(lineRows[0].po_id);
    expect(flatRows[0].description).toBe("AMC visit");
  });

  it("skips supplementary POs", () => {
    const { poRows } = buildPoEntryExportData([
      ...samplePos,
      { id: "sup-1", isSupplementary: true, ocNumber: "X", ratePerCategory: [{ qty: 1, rate: 1 }] },
    ]);
    expect(poRows.map((r) => r.po_id)).toEqual(["po-1", "po-2"]);
  });

  it("filters by contract date overlap", () => {
    expect(poOverlapsDateRange(samplePos[0], "2026-12-15", "2026-12-20")).toBe(true);
    expect(poOverlapsDateRange(samplePos[0], "2027-01-01", "2027-01-31")).toBe(false);
    expect(poOverlapsDateRange(samplePos[1], "2026-12-01", "2026-12-31")).toBe(false);
    expect(poOverlapsDateRange(samplePos[0], "", "")).toBe(true);
  });

  it("exposes stable column headers for import reuse", () => {
    expect(PO_EXPORT_HEADER_COLUMNS.some((c) => c.key === "po_id")).toBe(true);
    expect(PO_EXPORT_LINE_COLUMNS.some((c) => c.key === "po_id")).toBe(true);
    expect(PO_EXPORT_FLAT_COLUMNS.some((c) => c.key === "line_amount")).toBe(true);
  });
});
