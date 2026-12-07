/**
 * PO / WO Entry export (Excel + CSV) from live billing.po_wo + po_rate_category data.
 * Used by Maintenance → M&M PO Entry (and the shared Commercial R&M PO Entry list).
 * Does not write to the database.
 */

import * as XLSX from "xlsx";
import { formatDateDdMmYyyy } from "../../../utils/dateDisplay";
import { resolveBillingPoBasis, PO_BASIS_WITHOUT_PO } from "../../../constants/poBasis";
import { getApprovalBadge } from "../../../utils/commercialPoApproval";

const GST_SUPPLY_LABELS = {
  intra: "CGST + SGST (same state)",
  inter: "IGST (other state)",
  sez_zero: "0% GST (SEZ / nil rated)",
};

function asText(value) {
  if (value == null) return "";
  return String(value).trim();
}

function asIsoDate(value) {
  const raw = asText(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : raw;
}

function asDisplayDate(value) {
  const iso = asIsoDate(value);
  return formatDateDdMmYyyy(iso) || iso || "";
}

function asNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function csvEscape(value) {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function downloadBlob(content, filename, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function stampNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function gstSupplyLabel(value) {
  const key = asText(value).toLowerCase();
  return GST_SUPPLY_LABELS[key] || asText(value);
}

function poBasisLabel(po) {
  return resolveBillingPoBasis(po) === PO_BASIS_WITHOUT_PO ? "Without PO" : "With PO";
}

function approvalLabel(po) {
  const badge = getApprovalBadge(po?.approvalStatus, po);
  return asText(badge?.label || po?.approvalStatus);
}

function lineAmount(qty, rate) {
  const q = asNumber(qty);
  const r = asNumber(rate);
  if (q == null || r == null) return null;
  return Math.round(q * r * 100) / 100;
}

/** Header columns — one row per PO (Sheet: POs). */
export const PO_EXPORT_HEADER_COLUMNS = [
  { key: "po_id", label: "PO ID" },
  { key: "oc_number", label: "OC Number" },
  { key: "po_wo_number", label: "PO/WO Number" },
  { key: "vertical", label: "Vertical" },
  { key: "po_basis", label: "PO Basis" },
  { key: "approval_status", label: "Approval Status" },
  { key: "vendor_code", label: "Vendor Code" },
  { key: "client_legal_name", label: "Client Legal Name" },
  { key: "site_id", label: "Site ID" },
  { key: "location_name", label: "Location" },
  { key: "billing_address", label: "Billing Address" },
  { key: "shipping_address", label: "Shipping Address" },
  { key: "pincode", label: "Bill-to Pincode" },
  { key: "ship_to_pincode", label: "Ship-to Pincode" },
  { key: "place_of_supply", label: "Place of Supply" },
  { key: "gstin", label: "GSTIN" },
  { key: "pan_number", label: "PAN" },
  { key: "gst_supply_type", label: "GST Supply Type" },
  { key: "gst_supply_type_label", label: "GST Supply Type Label" },
  { key: "coordinator", label: "Coordinator" },
  { key: "contact_number", label: "Contact Number" },
  { key: "contact_email", label: "Contact Email" },
  { key: "billing_type", label: "Billing Type" },
  { key: "billing_cycle", label: "Billing Cycle (days)" },
  { key: "billing_frequency", label: "Billing Frequency" },
  { key: "payment_terms", label: "Payment Terms" },
  { key: "advance_percent", label: "Advance %" },
  { key: "service_description", label: "Service Description" },
  { key: "hsn_code", label: "HSN Code" },
  { key: "sac_code", label: "SAC Code" },
  { key: "total_contract_value", label: "Total Contract Value" },
  { key: "start_date", label: "Start Date (ISO)" },
  { key: "end_date", label: "End Date (ISO)" },
  { key: "start_date_display", label: "Start Date" },
  { key: "end_date_display", label: "End Date" },
  { key: "po_received_date", label: "PO Received Date (ISO)" },
  { key: "po_received_date_display", label: "PO Received Date" },
  { key: "po_date", label: "PO Date (ISO)" },
  { key: "po_date_display", label: "PO Date" },
  { key: "remarks", label: "Remarks" },
  { key: "revised_po", label: "Revised PO" },
  { key: "renewal_pending", label: "Renewal Pending" },
  { key: "line_item_count", label: "Line Item Count" },
  { key: "created_at", label: "Created At" },
  { key: "updated_at", label: "Updated At" },
];

/** Line columns — linked to PO via po_id / oc_number / po_wo_number (Sheet: LineItems). */
export const PO_EXPORT_LINE_COLUMNS = [
  { key: "po_id", label: "PO ID" },
  { key: "oc_number", label: "OC Number" },
  { key: "po_wo_number", label: "PO/WO Number" },
  { key: "line_no", label: "Line No" },
  { key: "description", label: "Line Description" },
  { key: "hsn_sac", label: "Line HSN/SAC" },
  { key: "material_code", label: "Material Code" },
  { key: "qty", label: "Qty" },
  { key: "rate", label: "Rate" },
  { key: "line_amount", label: "Line Amount (Qty × Rate)" },
  { key: "penalty", label: "Line Penalty" },
  { key: "rate_escalation_1", label: "Rate Escalation 1" },
  { key: "rate_escalation_2", label: "Rate Escalation 2" },
  { key: "rate_escalation_3", label: "Rate Escalation 3" },
  { key: "rate_escalation_4", label: "Rate Escalation 4" },
];

/** Flat row = PO header + one line (CSV / Flat sheet). */
export const PO_EXPORT_FLAT_COLUMNS = [
  ...PO_EXPORT_HEADER_COLUMNS.filter((c) => c.key !== "line_item_count"),
  ...PO_EXPORT_LINE_COLUMNS.filter((c) => !["po_id", "oc_number", "po_wo_number"].includes(c.key)),
];

function mapPoHeaderRow(po) {
  const lines = Array.isArray(po?.ratePerCategory) ? po.ratePerCategory : [];
  const startIso = asIsoDate(po?.startDate ?? po?.start_date);
  const endIso = asIsoDate(po?.endDate ?? po?.end_date);
  const receivedIso = asIsoDate(po?.poReceivedDate ?? po?.po_received_date);
  const poDateIso = asIsoDate(po?.poDate ?? po?.po_date);
  return {
    po_id: asText(po?.id),
    oc_number: asText(po?.ocNumber ?? po?.oc_number),
    po_wo_number: asText(po?.poWoNumber ?? po?.po_wo_number),
    vertical: asText(po?.vertical),
    po_basis: poBasisLabel(po),
    approval_status: approvalLabel(po),
    vendor_code: asText(po?.vendorCode ?? po?.vendor_code),
    client_legal_name: asText(po?.legalName ?? po?.legal_name),
    site_id: asText(po?.siteId ?? po?.site_id),
    location_name: asText(po?.locationName ?? po?.location_name),
    billing_address: asText(po?.billingAddress ?? po?.billing_address),
    shipping_address: asText(po?.shippingAddress ?? po?.shipping_address),
    pincode: asText(po?.pincode),
    ship_to_pincode: asText(po?.shipToPincode ?? po?.ship_to_pincode),
    place_of_supply: asText(po?.placeOfSupply ?? po?.place_of_supply),
    gstin: asText(po?.gstin),
    pan_number: asText(po?.panNumber ?? po?.pan_number),
    gst_supply_type: asText((po?.gstSupplyType ?? po?.gst_supply_type) || "intra"),
    gst_supply_type_label: gstSupplyLabel((po?.gstSupplyType ?? po?.gst_supply_type) || "intra"),
    coordinator: asText(po?.currentCoordinator ?? po?.current_coordinator),
    contact_number: asText(po?.contactNumber ?? po?.contact_number),
    contact_email: asText(po?.contactEmail ?? po?.contact_email),
    billing_type: asText(po?.billingType ?? po?.billing_type ?? po?.poType),
    billing_cycle: asNumber(po?.billingCycle ?? po?.billing_cycle),
    billing_frequency: asText(po?.billingFrequency ?? po?.billing_frequency),
    payment_terms: asText(po?.paymentTerms ?? po?.payment_terms),
    advance_percent: asNumber(po?.advancePercent ?? po?.advance_percent ?? po?.customPaymentTermsPercent),
    service_description: asText(po?.serviceDescription ?? po?.service_description),
    hsn_code: asText(po?.hsnCode ?? po?.hsn_code ?? po?.hsnSac),
    sac_code: asText(po?.sacCode ?? po?.sac_code),
    total_contract_value: asNumber(po?.totalContractValue ?? po?.total_contract_value),
    start_date: startIso,
    end_date: endIso,
    start_date_display: asDisplayDate(startIso),
    end_date_display: asDisplayDate(endIso),
    po_received_date: receivedIso,
    po_received_date_display: asDisplayDate(receivedIso),
    po_date: poDateIso,
    po_date_display: asDisplayDate(poDateIso),
    remarks: asText(po?.remarks),
    revised_po: po?.revisedPO || po?.revised_po ? "Yes" : "No",
    renewal_pending: po?.renewalPending || po?.renewal_pending ? "Yes" : "No",
    line_item_count: lines.length,
    created_at: asText(po?.created_at ?? po?.createdAt),
    updated_at: asText(po?.updated_at ?? po?.updatedAt),
  };
}

function mapPoLineRow(po, line, lineNo) {
  const qty = asNumber(line?.qty ?? line?.quantity);
  const rate = asNumber(line?.rate);
  return {
    po_id: asText(po?.id),
    oc_number: asText(po?.ocNumber ?? po?.oc_number),
    po_wo_number: asText(po?.poWoNumber ?? po?.po_wo_number),
    line_no: lineNo,
    description: asText(line?.description ?? line?.designation),
    hsn_sac: asText(line?.hsnSac ?? line?.hsn_sac ?? line?.sacHsn ?? line?.sac_hsn),
    material_code: asText(line?.materialCode ?? line?.material_code),
    qty,
    rate,
    line_amount: lineAmount(qty, rate),
    penalty: asNumber(line?.penalty ?? line?.category_penalty),
    rate_escalation_1: asNumber(line?.rateEscalation1 ?? line?.rate_escalation_1),
    rate_escalation_2: asNumber(line?.rateEscalation2 ?? line?.rate_escalation_2),
    rate_escalation_3: asNumber(line?.rateEscalation3 ?? line?.rate_escalation_3),
    rate_escalation_4: asNumber(line?.rateEscalation4 ?? line?.rate_escalation_4),
  };
}

/**
 * Build export datasets from filtered PO objects (already scoped by search/filters).
 * Preserves PO ↔ line relationship via po_id / OC / PO-WO keys.
 */
export function buildPoEntryExportData(pos = []) {
  const list = Array.isArray(pos) ? pos : [];
  const poRows = [];
  const lineRows = [];
  const flatRows = [];

  for (const po of list) {
    if (!po || po.isSupplementary) continue;
    const header = mapPoHeaderRow(po);
    poRows.push(header);

    const lines = Array.isArray(po.ratePerCategory) ? po.ratePerCategory : [];
    if (!lines.length) {
      flatRows.push({
        ...header,
        line_no: null,
        description: "",
        hsn_sac: "",
        material_code: "",
        qty: null,
        rate: null,
        line_amount: null,
        penalty: null,
        rate_escalation_1: null,
        rate_escalation_2: null,
        rate_escalation_3: null,
        rate_escalation_4: null,
      });
      continue;
    }

    lines.forEach((line, idx) => {
      const lineRow = mapPoLineRow(po, line, idx + 1);
      lineRows.push(lineRow);
      flatRows.push({ ...header, ...lineRow });
    });
  }

  return { poRows, lineRows, flatRows };
}

function rowsToAoa(columns, rows) {
  const header = columns.map((c) => c.label);
  const body = rows.map((row) =>
    columns.map((c) => {
      const v = row[c.key];
      return v == null ? "" : v;
    })
  );
  return [header, ...body];
}

function sheetFromRows(columns, rows, name) {
  const ws = XLSX.utils.aoa_to_sheet(rowsToAoa(columns, rows));
  ws["!cols"] = columns.map((c) => ({ wch: Math.min(36, Math.max(12, String(c.label).length + 2)) }));
  return { name, ws };
}

function buildCsv(columns, rows) {
  const header = columns.map((c) => csvEscape(c.label)).join(",");
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const v = row[c.key];
        return csvEscape(v == null ? "" : v);
      })
      .join(",")
  );
  return `\uFEFF${[header, ...lines].join("\r\n")}`;
}

/**
 * Contract-period overlap with an optional ISO date range (inclusive).
 * Empty from/to means no bound on that side.
 */
export function poOverlapsDateRange(po, dateFrom, dateTo) {
  const from = asIsoDate(dateFrom);
  const to = asIsoDate(dateTo);
  if (!from && !to) return true;
  const start = asIsoDate(po?.startDate ?? po?.start_date) || asIsoDate(po?.poReceivedDate ?? po?.po_received_date);
  const end = asIsoDate(po?.endDate ?? po?.end_date) || start;
  if (!start && !end) return false;
  const rangeStart = start || end;
  const rangeEnd = end || start;
  if (from && rangeEnd && rangeEnd < from) return false;
  if (to && rangeStart && rangeStart > to) return false;
  return true;
}

/**
 * Download filtered POs as .xlsx (POs + LineItems + Flat sheets) or .csv (flat).
 * @param {object[]} pos
 * @param {{ format?: 'xlsx'|'csv', filenamePrefix?: string }} [options]
 */
export function downloadPoEntryExport(pos, { format = "xlsx", filenamePrefix = "mm-po-entry" } = {}) {
  const { poRows, lineRows, flatRows } = buildPoEntryExportData(pos);
  if (!poRows.length) {
    const err = new Error("No PO/WO records to export for the current filters.");
    err.code = "EMPTY_EXPORT";
    throw err;
  }

  const stamp = stampNow();
  const prefix = String(filenamePrefix || "po-entry").replace(/[^\w.-]+/g, "-");

  if (format === "csv") {
    const csv = buildCsv(PO_EXPORT_FLAT_COLUMNS, flatRows);
    downloadBlob(csv, `${prefix}-${stamp}.csv`, "text/csv;charset=utf-8;");
    return { poCount: poRows.length, lineCount: lineRows.length, format: "csv" };
  }

  const wb = XLSX.utils.book_new();
  const poSheet = sheetFromRows(PO_EXPORT_HEADER_COLUMNS, poRows, "POs");
  const lineSheet = sheetFromRows(PO_EXPORT_LINE_COLUMNS, lineRows, "LineItems");
  const flatSheet = sheetFromRows(PO_EXPORT_FLAT_COLUMNS, flatRows, "Flat");
  XLSX.utils.book_append_sheet(wb, poSheet.ws, poSheet.name);
  XLSX.utils.book_append_sheet(wb, lineSheet.ws, lineSheet.name);
  XLSX.utils.book_append_sheet(wb, flatSheet.ws, flatSheet.name);
  XLSX.writeFile(wb, `${prefix}-${stamp}.xlsx`);
  return { poCount: poRows.length, lineCount: lineRows.length, format: "xlsx" };
}
