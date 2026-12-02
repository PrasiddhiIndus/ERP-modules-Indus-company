/**
 * Marketing PO At Glance — Word export in the Product Trading format (IFSPL/PRT-OC/F&A/006,
 * "PO At GLANCE_Product Trading OC.doc"). Column grids, row heights, margins and wording are taken from that file:
 * a 7-column order grid, Lead Time beside Delivery Date, a "No/Yes" header row on the LD clause, Remarks in its own
 * table, and the three Product Trading sign-off boxes.
 * Uses the same form data as every other PO At Glance department (ocModel shape); only the layout differs.
 */
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, Header, ImageRun, Packer, Paragraph, Table, TableCell, TableLayoutType,
  TableRow, TextRun, UnderlineType, VerticalAlign, VerticalMergeType, WidthType,
} from "docx";
import {
  OC_COMPANY_NAME, OC_FORM_TITLE, OC_SIGNOFF_HEADING, contactBlank, emdSummary, formatIndianAmount, formatSignedAt,
  milestoneLines, penaltySummary, securityRowBlank, securityTypeLabel, splitList,
} from "../../projects/oc/ocModel";
import { MK_OC_DOC_REF, MK_OC_SIGNOFF_SLOTS } from "./mkOcDepartment";

export const MK_LOGO_SRC = "/maintenance/indus-ifs-logo.jpeg";

const FONT = "Arial";
const SIZE = 20; // 10 pt
const LINE = { style: BorderStyle.SINGLE, size: 8, color: "000000" };
const BORDERS = { top: LINE, bottom: LINE, left: LINE, right: LINE, insideHorizontal: LINE, insideVertical: LINE };
const MARGINS = { top: 0, bottom: 0, left: 108, right: 108 };
// Tables start 0.55" left of the margin, as in the format (Word measures it to the cell text, so less one cell margin).
const INDENT = { size: -792 - MARGINS.left, type: WidthType.DXA };
// Column grids in twips, taken from the Word file.
const MAIN = [2459, 1460, 3359, 851, 891, 526, 1434];
const CONTACT = [1893, 3260, 1984, 3843];
const REMARKS = [2430, 8550];
const SIGN = [3735, 3686, 3618];
const sum = (a, from = 0, n = a.length) => a.slice(from, from + n).reduce((s, w) => s + w, 0);
// Row heights in twips, as in the format.
const H = { row: 397, lead: 670, payment: 762, signHead: 393, signLabel: 246, signBox: 881 };

const run = (text, o = {}) => new TextRun({
  text: String(text ?? ""), font: o.font ?? FONT, size: o.size ?? SIZE, bold: o.bold, italics: o.italics, color: o.color,
  underline: o.underline ? { type: UnderlineType.SINGLE } : undefined,
});
const para = (children, o = {}) => new Paragraph({
  alignment: o.align, indent: o.indent ? { left: o.indent } : undefined, spacing: { before: o.before ?? 0, after: 0 }, children,
});

/** Paragraphs for plain text; "\n" starts a new paragraph. */
function text(value, o = {}) {
  const list = Array.isArray(value) ? value : String(value ?? "").split("\n");
  return list.map((l) => para([run(l, o)], o));
}

function cell(content, { cols, from = 0, span = 1, align, bold, merge, valign } = {}) {
  const children = Array.isArray(content) && content[0] instanceof Paragraph ? content : text(content, { align, bold });
  return new TableCell({
    width: { size: sum(cols, from, span), type: WidthType.DXA },
    columnSpan: span > 1 ? span : undefined,
    verticalMerge: merge,
    margins: MARGINS,
    verticalAlign: valign ?? VerticalAlign.CENTER,
    children,
  });
}

const row = (cells, twips) => new TableRow({
  cantSplit: true,
  height: twips ? { value: twips, rule: "atLeast" } : undefined,
  children: cells,
});

const table = (cols, rows) => new Table({
  width: { size: sum(cols), type: WidthType.DXA },
  columnWidths: cols,
  indent: INDENT,
  layout: TableLayoutType.FIXED,
  borders: BORDERS,
  rows,
});

const yesNoWord = (v) => (v === true ? "Yes" : v === false ? "No" : "");

/** yyyy-mm-dd → dd.mm.yyyy (PO/WO date style on the format). */
export function mkDate(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** yyyy-mm-dd → dd-Mon-yyyy (Delivery Date style on the format, e.g. 10-Dec-2026). */
export function mkDeliveryDate(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${MONTHS[Number(m[2]) - 1] || m[2]}-${m[1]}` : "";
}

/** "2,75,000.00" (INR) or "USD 2,75,000.00". */
export function mkContractValue(form) {
  if (!formatIndianAmount(form.contract_value)) return "";
  const amount = Number(form.contract_value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${form.currency && form.currency !== "INR" ? `${form.currency} ` : ""}${amount}`;
}

/** Lead Time is the entered text (the form's "Duration of Job" field); Delivery Date has its own cell. */
export const mkLeadTime = (form) => form.duration_of_job || "";

function paymentTerms(form) {
  const out = String(form.payment_terms || "").split("\n").filter((l, i, a) => l !== "" || a.length === 1);
  const ms = milestoneLines(form.payment_milestones);
  if (ms.length) out.push("Milestones:", ...ms.map((m, i) => `${i + 1}. ${m}`));
  return out;
}

function securityDetail(r) {
  return [
    r.pct !== "" ? `${r.pct}% of Contract Value` : "",
    r.due_days !== "" ? `due within ${r.due_days} days from PO date` : "",
    r.validity_text ? `Validity: ${r.validity_text}` : "",
  ].filter(Boolean).join(", ");
}

/** SD row values; ABG / PBG (not on the Product Trading format) go to "Any Other Information". */
export function mkSecurity(form) {
  const items = form.security_items.filter((r) => !securityRowBlank(r));
  const sd = items.find((r) => r.type === "SD");
  const others = items.filter((r) => r !== sd).map((r) => {
    const label = r.type === "SD" ? `${securityTypeLabel(r.type)}${r.applicable !== null ? `: ${yesNoWord(r.applicable)}` : ""}` : securityTypeLabel(r.type);
    const detail = securityDetail(r);
    return detail ? `${label} — ${detail}` : label;
  });
  const applicable = sd ? sd.applicable : null;
  return { applicable, details: applicable === true ? securityDetail(sd) : "", others };
}

/** E-mail addresses as blue underlined mailto links, as in the format. */
function emailRuns(emails) {
  const out = [];
  emails.forEach((e, i) => {
    if (i) out.push(run(", "));
    out.push(new ExternalHyperlink({
      link: `mailto:${e}`,
      children: [new TextRun({ text: e, font: FONT, size: SIZE, color: "0563C1", underline: { type: UnderlineType.SINGLE } })],
    }));
  });
  return out.length ? out : [run("")];
}

const clauseDetail = (enabled, detail) => (enabled === true ? detail : "");

/** SD / EMD / DLP / Warranty: label and answer merged over two rows; prompt on top, detail below. */
function clauseRows(label, value, prompt, detail) {
  return [
    row([
      cell(label, { cols: MAIN, merge: VerticalMergeType.RESTART }),
      cell(value, { cols: MAIN, from: 1, align: AlignmentType.CENTER, merge: VerticalMergeType.RESTART }),
      cell(prompt, { cols: MAIN, from: 2, span: 5 }),
    ], H.row),
    row([
      cell("", { cols: MAIN, merge: VerticalMergeType.CONTINUE }),
      cell("", { cols: MAIN, from: 1, merge: VerticalMergeType.CONTINUE }),
      cell(detail, { cols: MAIN, from: 2, span: 5 }),
    ], H.row),
  ];
}

/**
 * One sign-off box: the signer's signature image (saved boxes only, when given), name, and signing date and time.
 * `signatures[slot]` = { data, type, width, height } from ../../projects/oc/ocSignatureImages.js.
 */
function signatureCell(slot, form, i, signatures = {}) {
  const s = form.signoff[slot] || {};
  const signedAt = formatSignedAt(s.signed_at);
  const img = s.saved_by && s.signed_by ? signatures[slot] : null;
  const kids = s.signed_by
    ? [
      ...(img ? [para([new ImageRun({ type: img.type, data: img.data, transformation: { width: img.width, height: img.height } })], { align: AlignmentType.CENTER })] : []),
      para([run(s.signed_by, { bold: true, size: 18 })], { align: AlignmentType.CENTER }),
      para([run(signedAt ? `Digitally signed on ${signedAt}` : "", { italics: true, size: 14 })], { align: AlignmentType.CENTER }),
    ]
    : [para([run("")], { align: AlignmentType.CENTER })];
  return cell(kids, { cols: SIGN, from: i, valign: VerticalAlign.BOTTOM });
}

/**
 * @param {object} form  PO At Glance form state (ocModel shape, Marketing sign-off slots)
 * @param {{ logo?: ArrayBuffer|Uint8Array|null, signatures?: object }} [opts]  Indus Fire Safety logo (JPEG) for the header; signature images by slot
 */
export function buildMkOcDocument(form, { logo = null, signatures = {} } = {}) {
  const sec = mkSecurity(form);
  const otherInfo = [
    ...String(form.other_information || "").split("\n").filter(Boolean),
    ...(form.rto_insurance ? [`RTO / Insurance: ${form.rto_insurance}`] : []),
    ...sec.others,
  ];
  // The format lists the customer's User and Commercial contacts; blank rows keep those labels.
  const contacts = form.contacts.filter((c) => !contactBlank(c));
  const contactList = contacts.length ? contacts : [{ department: "User" }, { department: "Commercial" }];
  const contactRows = contactList.map((c) => row([
    cell(c.department ?? "", { cols: CONTACT }),
    cell([para([run(c.names ?? "", { bold: true })])], { cols: CONTACT, from: 1 }),
    cell(c.mobiles ? splitList(c.mobiles).join(", ") : "", { cols: CONTACT, from: 2, align: AlignmentType.CENTER }),
    cell([para(c.emails ? emailRuns(splitList(c.emails)) : [run("")], { align: AlignmentType.CENTER })], { cols: CONTACT, from: 3 }),
  ], H.row));

  const main = table(MAIN, [
    row([cell("Cost Center in Tally", { cols: MAIN }), cell(form.cost_center_tally, { cols: MAIN, from: 1, span: 6 })], H.row),
    row([
      cell("OC No.", { cols: MAIN }),
      cell(form.oc_no, { cols: MAIN, from: 1, span: 2, bold: true }),
      cell("Date", { cols: MAIN, from: 3 }),
      cell(mkDate(form.oc_date), { cols: MAIN, from: 4, span: 3, bold: true }),
    ], H.row),
    row([
      cell("Client Name & Address", { cols: MAIN }),
      cell([
        para([run(form.client_name)]),
        ...String(form.client_address || "").split("\n").filter(Boolean).map((l) => para([run(l, { bold: true })])),
      ], { cols: MAIN, from: 1, span: 2 }),
      cell(`Whether SEZ:   ${yesNoWord(form.is_sez)}`, { cols: MAIN, from: 3, span: 4 }),
    ], H.row),
    row([
      cell("PO/WO No.", { cols: MAIN }),
      cell(form.po_wo_no, { cols: MAIN, from: 1, span: 2, bold: true }),
      cell("Date", { cols: MAIN, from: 3 }),
      cell(mkDate(form.po_date), { cols: MAIN, from: 4, span: 3, bold: true }),
    ], H.row),
    row([cell("Project Description", { cols: MAIN }), cell(form.project_description, { cols: MAIN, from: 1, span: 6 })], H.row),
    row([
      cell("Lead Time", { cols: MAIN }),
      cell(mkLeadTime(form), { cols: MAIN, from: 1, span: 2 }),
      cell("Delivery Date", { cols: MAIN, from: 3, span: 2 }),
      cell(mkDeliveryDate(form.delivery_date), { cols: MAIN, from: 5, span: 2 }),
    ], H.lead),
    row([
      cell(["Contract Value ", "(Excl. Taxes)"], { cols: MAIN }),
      cell(mkContractValue(form), { cols: MAIN, from: 1, span: 2, bold: true }),
      cell("GST Applicability (%) ", { cols: MAIN, from: 3, span: 3 }),
      cell(form.gst_pct === "" || form.gst_pct == null ? "" : `${form.gst_pct}%`, { cols: MAIN, from: 6 }),
    ], H.row),
    row([cell("Payment terms", { cols: MAIN }), cell(paymentTerms(form), { cols: MAIN, from: 1, span: 6, bold: true })], H.payment),
    // LD: "No/Yes" header in the first row, the answer and the detail in the second, as on the format.
    row([
      cell(["LD / Penalty Clause, ", "if any"], { cols: MAIN, merge: VerticalMergeType.RESTART }),
      cell("No/Yes", { cols: MAIN, from: 1, align: AlignmentType.CENTER }),
      cell("If ‘YES’, Please specify applicable duration and % of Deduction", { cols: MAIN, from: 2, span: 5 }),
    ], H.row),
    row([
      cell("", { cols: MAIN, merge: VerticalMergeType.CONTINUE }),
      cell(yesNoWord(form.penalty.enabled), { cols: MAIN, from: 1, align: AlignmentType.CENTER }),
      cell(clauseDetail(form.penalty.enabled, penaltySummary(form.penalty)), { cols: MAIN, from: 2, span: 5 }),
    ], H.row),
    ...clauseRows("SD Applicability", yesNoWord(sec.applicable),
      "If \"YES\": Please specify applicable % of Contract Value and Validity period", sec.details),
    ...clauseRows("EMD", yesNoWord(form.emd.enabled),
      "If \"YES\": Confirm whether EMD Amount will be released (with date) or it will be adjusted against SD",
      clauseDetail(form.emd.enabled, emdSummary(form.emd))),
    ...clauseRows("Defect Liability Period", yesNoWord(form.dlp.enabled),
      "If \"YES\": Please specify Duration / Period", clauseDetail(form.dlp.enabled, form.dlp.detail_text)),
    ...clauseRows("Warranty / Guarantee", yesNoWord(form.warranty.enabled),
      "If \"YES\": Please specify", clauseDetail(form.warranty.enabled, form.warranty.detail_text)),
    row([cell("Any Other Information", { cols: MAIN }), cell(otherInfo.length ? otherInfo : "", { cols: MAIN, from: 1, span: 6 })], H.row),
  ]);

  const contactTable = table(CONTACT, [
    row(["Department", "Name", "Mobile No.", "E-mail address"].map((h, i) => cell(h, { cols: CONTACT, from: i, align: AlignmentType.CENTER })), H.row),
    ...contactRows,
  ]);

  const remarksTable = table(REMARKS, [
    row([cell("Remarks", { cols: REMARKS }), cell(form.remarks, { cols: REMARKS, from: 1 })], H.row),
  ]);

  const signTable = table(SIGN, [
    row([cell([para([run(OC_SIGNOFF_HEADING, { bold: true })])], { cols: SIGN, span: 3 })], H.signHead),
    row(MK_OC_SIGNOFF_SLOTS.map((s, i) => cell(s.label, { cols: SIGN, from: i, align: AlignmentType.CENTER })), H.signLabel),
    row(MK_OC_SIGNOFF_SLOTS.map((s, i) => signatureCell(s.slot, form, i, signatures)), H.signBox),
  ]);

  const header = new Header({
    children: [
      // Same placement as the format: logo after 17 spaces, reference line indented.
      para([run(" ".repeat(17), { bold: true, size: 21 }), ...(logo ? [new ImageRun({ type: "jpg", data: logo, transformation: { width: 54, height: 51 } })] : [])]),
      para([run(OC_COMPANY_NAME, { bold: true, size: 21 })]),
      para([run(MK_OC_DOC_REF, { size: 21 })], { indent: 5040 }),
    ],
  });

  return new Document({
    creator: OC_COMPANY_NAME,
    title: `${OC_FORM_TITLE} ${form.oc_no || ""}`.trim(),
    styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 397, bottom: 425, left: 1440, right: 658, header: 170, footer: 709 },
        },
      },
      headers: { default: header },
      children: [
        para([run("")], { align: AlignmentType.CENTER }),
        para([run(OC_FORM_TITLE, { bold: true, size: 26, underline: true })], { align: AlignmentType.CENTER }),
        para([run("")], { align: AlignmentType.CENTER }),
        main,
        para([run("Customer’s contact details:", { bold: true })], { before: 120 }),
        contactTable,
        para([run("")]),
        remarksTable,
        para([run(`Date:${mkDate(form.remarks_date)}`)]),
        signTable,
      ],
    }],
  });
}

async function loadLogo() {
  try {
    const res = await fetch(MK_LOGO_SRC);
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch (e) {
    console.warn("[PO At Glance] logo not loaded; exporting without it", e);
    return null;
  }
}

export const buildMkOcDocx = async (form, { signatures = {} } = {}) =>
  Packer.toBlob(buildMkOcDocument(form, { logo: await loadLogo(), signatures }));
export const buildMkOcDocxBuffer = (form, opts) => Packer.toBuffer(buildMkOcDocument(form, opts));
