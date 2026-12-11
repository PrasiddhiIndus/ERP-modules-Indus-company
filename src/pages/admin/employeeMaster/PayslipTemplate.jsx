import React from "react";
import { INDUS_LOGO_SRC } from "../../../constants/branding";
import { rupeesInWords } from "../../../lib/amountInWords";
import {
  ESIC_EXEMPTED_LABEL,
  formatEsicForPayslip,
  formatUanForPayslip,
  resolveStatutoryIdsForEmployee,
} from "../../../lib/employeeStatutoryIds";
import { MASKED_SECRET, salaryFiguresHidden } from "../../adminOperations/salaryAdmin/salaryPrivacy";

const COMPANY_NAME = "Indus Fire Safety Pvt Ltd";
const COMPANY_ADDRESS =
  "Block No 501, Indus House, Opposite GSFC Main Gate, Dashrath, Vadodara, Gujarat. Pin 391740.";
const HR_EMAIL = "shilpa@indusfire.com";

/** Same palette as tax invoice / billing receipts */
const BLUE = "#1a3a6c";
const BLUE_DEEP = "#123d7c";
const BLUE_SOFT = "#f0f4fa";
const BLUE_ROW = "#f8f9fc";
const BLUE_FOOT = "#d9e4f5";
const INK = "#1f2937";
const MUTED = "#4b5563";
const LINE = "#bbbbbb";
const RULE = "#1a3a6c";

/**
 * Printable / PDF-ready salary slip — billing-invoice design language (navy tables, bordered panels).
 */
export default function PayslipTemplate({
  payslip,
  companyName = COMPANY_NAME,
  companyAddress = COMPANY_ADDRESS,
}) {
  if (!payslip) return null;

  const takeHomeOnly = Boolean(payslip.take_home_structure);

  const earnRows = takeHomeOnly
    ? [{ label: "Net Salary", amount: payslip.net_salary }]
    : [
        ...(payslip.annexure_structure
          ? [
              { label: "Basic", amount: payslip.basic_earned },
              { label: "HRA", amount: payslip.hra_earned },
              { label: "Conveyance Allowance", amount: payslip.conveyance_earned },
              { label: "Advance Against Statutory Bonus", amount: payslip.stat_bonus_earned },
              { label: "Medical Allowance", amount: payslip.medical_earned },
              { label: "Special Allowance", amount: payslip.special_allowance },
              { label: "Performance Incentive", amount: payslip.perf_incentive_earned },
              ...(payslip.extra_earnings || []),
            ]
          : [
              { label: "Earned basic", amount: payslip.basic_earned },
              { label: "HRA", amount: payslip.hra_earned },
              { label: "Other allowances", amount: payslip.special_allowance },
            ]),
        ...(payslip.custom_components || [])
          .filter((c) => c.kind === "earning")
          .map((c) => ({ label: c.name || c.code || "Earning", amount: c.amount ?? c.earned })),
      ]
        .map(normalizeMoneyRow)
        .filter(Boolean);

  const dedRows = takeHomeOnly
    ? []
    : [
        { label: "Employee PF", amount: payslip.emp_pf },
        { label: "ESIC", amount: payslip.emp_esic },
        { label: "Professional tax", amount: payslip.pt_amount },
        { label: "Loan", amount: payslip.loan },
        { label: "Salary advance", amount: payslip.sal_adv },
        { label: "Unpaid / Paid", amount: payslip.unpaid_paid },
        { label: "TDS", amount: payslip.tds },
        ...(payslip.extra_deductions || []),
        ...(payslip.custom_components || [])
          .filter((c) => c.kind === "deduction")
          .map((c) => ({ label: c.name || c.code || "Deduction", amount: c.amount ?? c.earned })),
      ]
        .map(normalizeMoneyRow)
        .filter(Boolean);

  const monthDays = Number(payslip.month_days) || 0;
  const presentDays = Number(payslip.present_days) || 0;
  // Prefer register weekoff stamped at generate time. Never invent WO from
  // (working days − present) — that confuses salary divisor days with calendar offs.
  const weeklyOff =
    payslip.weekly_off != null && payslip.weekly_off !== ""
      ? Math.max(0, Number(payslip.weekly_off) || 0)
      : (() => {
          const y = Number(payslip.pay_year);
          const m = Number(payslip.pay_month);
          if (!Number.isFinite(y) || m < 1 || m > 12) return 0;
          const last = new Date(y, m, 0).getDate();
          let sundays = 0;
          for (let d = 1; d <= last; d += 1) {
            if (new Date(y, m - 1, d).getDay() === 0) sundays += 1;
          }
          return sundays;
        })();
  const lwpDays = Number(payslip.lwp_days || 0);
  const prevAdjDays = parseSlipAmount(payslip.prev_adj_days);
  const showPrevAdj = prevAdjDays != null && prevAdjDays !== 0;
  // October (LWP deducted this month) keeps the original slip.
  // November (previous LWP paid back) uses the two-column arrear sheet.
  const arrearLayout = !takeHomeOnly && payslipUsesArrearLayout(payslip);
  const pairedEarn = arrearLayout ? arrangeLwpEarnings(earnRows) : earnRows;
  const pairedDed = arrearLayout ? arrangeLwpDeductions(dedRows, payslip) : dedRows;

  const workLocation = payslip.work_location || "Head Office";
  const hidePay = salaryFiguresHidden();
  const statutory = resolveStatutoryIdsForEmployee({
    employeeCode: payslip.employee_code,
    uan_no: payslip.uan_no,
    uan_number: payslip.uan_number,
    uan: payslip.uan,
    esic_no: payslip.esic_no,
    esic_number: payslip.esic_number,
    esic: payslip.esic,
  });
  const uan = hidePay ? MASKED_SECRET : formatUanForPayslip(statutory.uan_no, "Not linked");
  const esicNo = hidePay ? MASKED_SECRET : formatEsicForPayslip(statutory.esic_no);
  const pan = hidePay
    ? MASKED_SECRET
    : displayOrFallback(
        firstFilled(payslip.pan_card, payslip.pan_card_no, payslip.pan_no, payslip.pan),
        "Not linked"
      );
  const ifsc = hidePay
    ? MASKED_SECRET
    : displayOrFallback(firstFilled(payslip.ifsc, payslip.ifsc_code), "Not linked");
  const bankAc = hidePay ? MASKED_SECRET : displayOrFallback(payslip.account_no, "Not linked");

  const net = Number(payslip.net_salary) || 0;
  const words = hidePay ? MASKED_SECRET : rupeesInWords(net);

  const metaLine = payslip.employee_code ? `Employee code ${payslip.employee_code}` : "";

  const whiteHeader = {
    color: "#ffffff",
    WebkitTextFillColor: "#ffffff",
    opacity: 1,
  };

  return (
    <div
      className="erp-paper"
      style={{
        width: "210mm",
        maxWidth: "100%",
        margin: "0 auto",
        boxSizing: "border-box",
        background: "#fff",
        color: INK,
        fontFamily: '"Segoe UI", Calibri, "Helvetica Neue", Arial, sans-serif',
        fontSize: 11,
        lineHeight: 1.4,
        border: `1px solid ${LINE}`,
      }}
    >
      {/* Letterhead */}
      <div style={{ padding: "16px 22px 12px", display: "flex", alignItems: "flex-start", gap: 14 }}>
        <img
          src={INDUS_LOGO_SRC}
          alt=""
          style={{ width: 56, height: 56, objectFit: "contain", flexShrink: 0 }}
        />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: 15,
              fontWeight: 700,
              color: BLUE,
              letterSpacing: "0.3px",
              textTransform: "uppercase",
            }}
          >
            {companyName}
          </div>
          <div style={{ marginTop: 3, fontSize: 9.5, color: MUTED, maxWidth: 420, lineHeight: 1.45 }}>
            {companyAddress}
          </div>
          <div style={{ marginTop: 3, fontSize: 9, color: BLUE }}>
            For queries — {HR_EMAIL}
          </div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0, paddingTop: 2 }}>
          <div
            style={{
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: BLUE,
            }}
          >
            Salary Slip
          </div>
          <div
            style={{
              marginTop: 4,
              fontSize: 16,
              fontWeight: 600,
              color: INK,
              letterSpacing: "-0.01em",
            }}
          >
            {payslip.month_label || "—"}
          </div>
        </div>
      </div>

      {/* Title band — invoice style */}
      <div style={{ padding: "0 22px" }}>
        <div
          style={{
            borderTop: `2px solid ${RULE}`,
            borderBottom: `2px solid ${RULE}`,
            padding: "7px 0",
            textAlign: "center",
          }}
        >
          <div
            style={{
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: "0.8px",
              textTransform: "uppercase",
              color: BLUE,
            }}
          >
            Salary Slip · {payslip.month_label || "—"}
          </div>
          <div
            style={{
              marginTop: 2,
              fontSize: 8,
              fontWeight: 600,
              letterSpacing: "0.35px",
              textTransform: "uppercase",
              color: BLUE,
            }}
          >
            Original for employee
          </div>
        </div>
      </div>

      {/* Employee identity strip */}
      <div
        style={{
          margin: "10px 22px 0",
          background: BLUE_SOFT,
          border: `1px solid ${LINE}`,
          padding: "10px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: INK }}>{payslip.employee_name || "—"}</div>
          <div style={{ marginTop: 2, fontSize: 10, color: MUTED }}>{metaLine || "—"}</div>
        </div>
      </div>

      {/* Meta panels — 3 columns like invoice buyer blocks */}
      <div style={{ padding: "10px 22px 0" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            border: `1px solid ${LINE}`,
          }}
        >
          <MetaPanel title="Employee details" borderRight>
            <MetaRow label="Designation" value={payslip.designation || "—"} />
            <MetaRow label="Department" value={payslip.department || "—"} />
            <MetaRow label="Date of joining" value={formatLongDate(payslip.date_of_joining)} />
            <MetaRow label="Confirmation date" value={formatLongDate(payslip.confirmation_date)} />
            <MetaRow label="Work location" value={workLocation} />
          </MetaPanel>
          <MetaPanel title="Statutory & bank" borderRight>
            <MetaRow label="UAN number" value={uan} mutedFallback />
            <MetaRow label="ESIC number" value={esicNo} mutedFallback />
            <MetaRow label="Bank account" value={bankAc} mutedFallback />
            <MetaRow label="PAN" value={pan} mutedFallback />
            <MetaRow label="IFSC number" value={ifsc} mutedFallback />
          </MetaPanel>
          <MetaPanel title="Days summary">
            <MetaRow label="Working days" value={monthDays || "—"} />
            <MetaRow label="Present days" value={presentDays || "—"} />
            <MetaRow label="Weekly off" value={weeklyOff} />
            <MetaRow label="LWP" value={lwpDays} />
            {showPrevAdj ? (
              <MetaRow label="Prev. adj. days" value={<SignedDays value={prevAdjDays} />} />
            ) : null}
          </MetaPanel>
        </div>
      </div>

      {/* Original two tables, unless this month pays previous LWP as arrears. */}
      {arrearLayout ? (
        <div style={{ padding: "12px 22px 0" }}>
          <PairedMoneyTable
            earnRows={pairedEarn}
            dedRows={pairedDed}
            earnFooterLabel="Total gross earnings"
            earnFooterValue={payslip.gross_wages}
            dedFooterLabel="Total deductions"
            dedFooterValue={payslip.total_ded}
            afterEarn={
              Number(payslip.voucher_amount)
                ? [{ label: "Voucher amount", amount: Number(payslip.voucher_amount) }]
                : []
            }
            whiteHeader={whiteHeader}
          />
        </div>
      ) : (
        <div
          style={{
            padding: "12px 22px 0",
            display: "grid",
            gridTemplateColumns: takeHomeOnly ? "1fr" : "1fr 1fr",
            gap: 12,
          }}
        >
          <MoneyTable
            title={takeHomeOnly ? "Payable" : "Earnings"}
            rows={earnRows}
            footerLabel={takeHomeOnly ? "Net Salary" : "Total gross earnings"}
            footerValue={takeHomeOnly ? payslip.net_salary : payslip.gross_wages}
            afterFooter={[
              {
                label: "Voucher amount",
                amount: Number(payslip.voucher_amount) || 0,
              },
            ]}
            whiteHeader={whiteHeader}
          />
          {!takeHomeOnly ? (
            <MoneyTable
              title="Deductions"
              rows={dedRows}
              footerLabel="Total deductions"
              footerValue={payslip.total_ded}
              whiteHeader={whiteHeader}
            />
          ) : null}
        </div>
      )}

      {/* Amount in words + Net pay — invoice total style */}
      <div style={{ padding: "12px 22px 0" }}>
        <div
          style={{
            border: `1px solid ${LINE}`,
            background: BLUE_SOFT,
            padding: "8px 12px",
          }}
        >
          <div
            style={{
              fontSize: 8,
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: BLUE,
            }}
          >
            Amount payable (in words)
          </div>
          <div style={{ marginTop: 3, fontSize: 11, color: INK, fontWeight: 500 }}>{words}</div>
        </div>
      </div>

      <div style={{ padding: "0 22px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "stretch",
            border: `1px solid ${LINE}`,
            borderTop: "none",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              flex: 1,
              padding: "12px 14px",
              background: "#fff",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
            }}
          >
            <div
              style={{
                fontSize: 9,
                fontWeight: 700,
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                color: BLUE,
              }}
            >
              Net Pay
            </div>
            <div style={{ marginTop: 3, fontSize: 10, color: MUTED }}>
              Credit to salary account after deductions
            </div>
          </div>
          <div
            style={{
              minWidth: 168,
              padding: "12px 16px",
              background: BLUE_DEEP,
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              fontSize: 22,
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
              letterSpacing: "-0.02em",
              whiteSpace: "nowrap",
            }}
          >
            ₹ {money2(payslip.net_salary)}
          </div>
        </div>
      </div>

      {payslip.show_month_remarks === true && payslip.month_remarks ? (
        <div style={{ padding: "10px 22px 0" }}>
          <div
            style={{
              border: `1px solid ${LINE}`,
              background: "#fff",
              padding: "8px 12px",
            }}
          >
            <div
              style={{
                fontSize: 8,
                fontWeight: 700,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: BLUE,
              }}
            >
              Remarks
            </div>
            <div
              style={{
                marginTop: 4,
                fontSize: 10.5,
                color: INK,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {payslip.month_remarks}
            </div>
          </div>
        </div>
      ) : null}

      {/* Footer bar — invoice footer */}
      <div
        style={{
          marginTop: 14,
          background: BLUE,
          color: BLUE_FOOT,
          padding: "8px 22px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          fontSize: 9,
          borderTop: `1px solid #16335d`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <VerifiedTick />
          <span>
            System-generated slip · No signature required · Verified by Indus ERP
          </span>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          {payslip.processed_on || payslip.generated_at ? (
            <>
              Processed on{" "}
              {payslip.processed_on
                ? new Date(`${payslip.processed_on}T12:00:00`).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })
                : new Date(payslip.generated_at).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })}
            </>
          ) : (
            "—"
          )}
        </div>
      </div>
    </div>
  );
}

/** Drawn as SVG (not a ✓ glyph) so it stays centred in the PDF capture. */
function VerifiedTick() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" style={{ display: "block", flexShrink: 0 }} aria-hidden>
      <circle cx="8" cy="8" r="8" fill="rgba(255,255,255,0.18)" />
      <path
        d="M4.6 8.2 L7 10.5 L11.4 5.8"
        fill="none"
        stroke="#ffffff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MetaPanel({ title, children, borderRight = false }) {
  return (
    <div
      style={{
        padding: "10px 12px",
        borderRight: borderRight ? `1px solid ${LINE}` : "none",
        minWidth: 0,
        background: "#fff",
      }}
    >
      <div
        style={{
          fontSize: 9,
          fontWeight: 700,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: BLUE,
          borderBottom: `1px solid ${LINE}`,
          paddingBottom: 6,
          marginBottom: 8,
        }}
      >
        {title}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>{children}</div>
    </div>
  );
}

function MetaRow({ label, value, mutedFallback = false }) {
  const isFallback =
    mutedFallback &&
    (value === "Not linked" ||
      value === "Not applicable" ||
      value === ESIC_EXEMPTED_LABEL ||
      value === "—" ||
      value == null ||
      value === "");
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "42% 1fr",
        gap: 8,
        alignItems: "baseline",
      }}
    >
      <span style={{ fontSize: 9.5, color: MUTED, fontWeight: 500 }}>{label}</span>
      <span
        style={{
          fontSize: 10.5,
          fontWeight: 400,
          color: isFallback ? "#9ca3af" : INK,
          textAlign: "right",
          wordBreak: "break-word",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value == null || value === "" ? "—" : value}
      </span>
    </div>
  );
}

const EARN_CANON = [
  { key: "basic", names: ["basic", "basic pay", "earned basic"], arr: "Arr. Basic" },
  { key: "hra", names: ["hra", "house rent allowance", "house rent allow"], arr: "Arr. HRA" },
  { key: "conveyance", names: ["conveyance", "conveyance allowance"], arr: "Arr. Conveyance" },
  {
    key: "bonus",
    names: ["advance against statutory bonus", "statutory bonus", "stat bonus"],
    arr: "Arr. Statutory Bonus",
  },
  { key: "medical", names: ["medical", "medical allowance"], arr: "Arr. Medical" },
  { key: "special", names: ["special allowance", "other allowances"], arr: "Arr. Special Allowance" },
  { key: "perf", names: ["performance incentive"], arr: "Arr. Performance Incentive" },
];

const DED_CANON = [
  { key: "pf", names: ["employee pf", "ee pf", "ee pf contribution", "pf", "epf"], arr: "Arr. PF" },
  { key: "esic", names: ["esic", "employee esic", "ee esic"], arr: "Arr. ESIC" },
  { key: "pt", names: ["professional tax", "prof tax", "pt"], arr: "Arr. Professional tax" },
];

/** "Arrears of Basic", "Arr. Basic", "Arr Basic", "Basic-ADJ" are arrear lines. */
export function isArrearLineLabel(label) {
  const s = String(label || "").trim();
  return /^(arr\.?\s+|arrears?\s+of\s+)/i.test(s) || /-adj$/i.test(s);
}

function arrearStem(label) {
  return String(label || "")
    .trim()
    .replace(/-adj$/i, "")
    .replace(/^arrears?\s+of\s+/i, "")
    .replace(/^arr\.?\s+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function canonHit(label, table) {
  const stem = isArrearLineLabel(label)
    ? arrearStem(label)
    : String(label || "").trim().toLowerCase();
  return table.find((c) => c.names.includes(stem)) || null;
}

function arrDisplayLabel(label, table) {
  const hit = canonHit(label, table);
  if (hit) return hit.arr;
  const stem = arrearStem(label);
  if (!stem) return "Arr.";
  const titled = stem.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  return `Arr. ${titled}`;
}

function arrangeWithArrears(rows, table) {
  const regular = [];
  const arrears = [];
  for (const raw of rows || []) {
    if (!raw?.label) continue;
    const amount = parseSlipAmount(raw.amount ?? raw.earned ?? raw.value);
    if (amount == null || amount === 0) continue;
    const label = String(raw.label).trim();
    if (isArrearLineLabel(label)) {
      const hit = canonHit(label, table);
      arrears.push({
        key: hit?.key || `other:${arrearStem(label)}`,
        label: arrDisplayLabel(label, table),
        amount,
        tilde: true,
      });
    } else {
      regular.push({ label, amount, key: canonHit(label, table)?.key || null });
    }
  }
  const summed = [];
  for (const row of arrears) {
    const prev = summed.find((s) => s.key === row.key && s.label === row.label);
    if (prev) prev.amount = Math.round((prev.amount + row.amount) * 100) / 100;
    else summed.push({ ...row, tilde: true });
  }
  const used = new Set();
  const out = [];
  for (const row of regular) {
    out.push({ label: row.label, amount: row.amount });
    if (!row.key) continue;
    summed.forEach((rowArrear, index) => {
      if (rowArrear.key === row.key && !used.has(index)) {
        out.push({ label: rowArrear.label, amount: rowArrear.amount, tilde: true });
        used.add(index);
      }
    });
  }
  summed.forEach((rowArrear, index) => {
    if (!used.has(index)) out.push({ label: rowArrear.label, amount: rowArrear.amount, tilde: true });
  });
  return out;
}

/**
 * Earnings for the arrear slip: each pay head, then "Arr. …" directly under it.
 * Only rows with an amount are kept. The LWP month itself is not rewritten.
 */
export function arrangeLwpEarnings(rows) {
  return arrangeWithArrears(rows, EARN_CANON);
}

/** Deductions for the arrear slip, with Arr. PF (and Arr. ESIC) under the parent head. */
export function arrangeLwpDeductions(rows, payslip = {}) {
  const extra = [];
  const pf = parseSlipAmount(payslip?.pf_arrear ?? payslip?.emp_pf_arrear);
  const hasPf = (rows || []).some(
    (row) => isArrearLineLabel(row?.label) && canonHit(row.label, DED_CANON)?.key === "pf"
  );
  if (pf != null && pf !== 0 && !hasPf) extra.push({ label: "Arrears of PF", amount: pf });
  const esic = parseSlipAmount(payslip?.esic_arrear ?? payslip?.emp_esic_arrear);
  const hasEsic = (rows || []).some(
    (row) => isArrearLineLabel(row?.label) && canonHit(row.label, DED_CANON)?.key === "esic"
  );
  if (esic != null && esic !== 0 && !hasEsic) extra.push({ label: "Arrears of ESIC", amount: esic });
  return arrangeWithArrears([...(rows || []), ...extra], DED_CANON);
}

/**
 * New two-column slip only when this month carries previous LWP
 * (prev. adj. days, component arrears, or PF / ESIC arrears).
 * A month that only deducts LWP keeps the original slip.
 */
export function payslipUsesArrearLayout(payslip) {
  if (!payslip || payslip.take_home_structure) return false;
  const prev = parseSlipAmount(payslip.prev_adj_days);
  if (prev != null && prev !== 0) return true;
  const pf = parseSlipAmount(payslip.pf_arrear ?? payslip.emp_pf_arrear);
  if (pf != null && pf !== 0) return true;
  const esic = parseSlipAmount(payslip.esic_arrear ?? payslip.emp_esic_arrear);
  if (esic != null && esic !== 0) return true;
  const bags = [
    ...(payslip.extra_earnings || []),
    ...(payslip.extra_deductions || []),
    ...(payslip.custom_components || []),
  ];
  return bags.some((row) => {
    const label = row?.label || row?.name || "";
    if (!isArrearLineLabel(label)) return false;
    const amount = parseSlipAmount(row.amount ?? row.earned ?? row.value);
    return amount != null && amount !== 0;
  });
}

/** Digits for the slip figure. The minus is drawn separately so PDF capture cannot turn it into "~". */
export function slipFigureModel(value) {
  const n = parseSlipAmount(value);
  if (n == null) return { negative: false, text: "" };
  return { negative: n < 0, text: formatInrAmount(Math.abs(n)) };
}

/**
 * Arrear slip only. One sheet, two columns — name, amount, name, amount —
 * so earnings and deductions share the same rows and the totals line up.
 * Letterhead, employee block, and net pay stay on the regular slip.
 */
function PairedMoneyTable({
  earnRows,
  dedRows,
  earnFooterLabel,
  earnFooterValue,
  dedFooterLabel,
  dedFooterValue,
  afterEarn = [],
  whiteHeader,
}) {
  const left = visibleAmountRows(earnRows, true);
  const right = visibleAmountRows(dedRows, true);
  const count = Math.max(left.length, right.length, 1);
  const extra = (afterEarn || []).filter((r) => r && r.label);
  const split = { borderLeft: `2px solid ${BLUE_DEEP}` };
  const nameCell = {
    border: `1px solid ${LINE}`,
    padding: "6px 10px",
    textAlign: "left",
    verticalAlign: "middle",
    color: MUTED,
    fontWeight: 400,
    fontSize: 10.5,
    lineHeight: 1.3,
    fontFamily: "Arial, Helvetica, sans-serif",
    whiteSpace: "normal",
    overflowWrap: "break-word",
    wordBreak: "normal",
    hyphens: "manual",
  };
  const amtCell = {
    border: `1px solid ${LINE}`,
    padding: "6px 8px 6px 6px",
    textAlign: "right",
    verticalAlign: "middle",
    color: INK,
    whiteSpace: "nowrap",
    fontFamily: "Arial, Helvetica, sans-serif",
    width: "18%",
  };
  const headCell = {
    ...whiteHeader,
    padding: "8px 10px",
    fontWeight: 700,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    fontSize: 9,
    fontFamily: "Arial, Helvetica, sans-serif",
    border: `1px solid ${LINE}`,
    textAlign: "left",
    verticalAlign: "middle",
    background: BLUE,
  };
  return (
    <table
      className="erp-table-exempt"
      style={{
        width: "100%",
        borderCollapse: "collapse",
        tableLayout: "fixed",
        border: `1px solid ${LINE}`,
        fontSize: 10.5,
        fontFamily: "Arial, Helvetica, sans-serif",
      }}
    >
      <colgroup>
        <col style={{ width: "32%" }} />
        <col style={{ width: "18%" }} />
        <col style={{ width: "32%" }} />
        <col style={{ width: "18%" }} />
      </colgroup>
      <thead>
        <tr style={{ background: BLUE, ...whiteHeader }}>
          <th style={headCell}>Earnings</th>
          <th style={{ ...headCell, textAlign: "right" }}>Amount (₹)</th>
          <th style={{ ...headCell, ...split }}>Deductions</th>
          <th style={{ ...headCell, textAlign: "right" }}>Amount (₹)</th>
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: count }, (_, i) => {
          const earn = left[i] || null;
          const ded = right[i] || null;
          const bg = i % 2 === 0 ? "#fff" : BLUE_ROW;
          return (
            <tr key={`pair-${i}`} style={{ background: bg }}>
              <td style={{ ...nameCell, background: bg }}>{earn ? earn.label : "\u00a0"}</td>
              <td style={{ ...amtCell, background: bg }}>
                {earn ? <SlipFigure value={earn.amount} tilde={earn.tilde} /> : "\u00a0"}
              </td>
              <td style={{ ...nameCell, background: bg, ...split }}>{ded ? ded.label : "\u00a0"}</td>
              <td style={{ ...amtCell, background: bg }}>
                {ded ? <SlipFigure value={ded.amount} tilde={ded.tilde} /> : "\u00a0"}
              </td>
            </tr>
          );
        })}
        <tr style={{ background: BLUE_SOFT }}>
          <td style={{ ...nameCell, background: BLUE_SOFT, fontWeight: 700, color: BLUE }}>
            {earnFooterLabel}
          </td>
          <td style={{ ...amtCell, background: BLUE_SOFT }}>
            <SlipFigure value={earnFooterValue} strong />
          </td>
          <td style={{ ...nameCell, background: BLUE_SOFT, fontWeight: 700, color: BLUE, ...split }}>
            {dedFooterLabel}
          </td>
          <td style={{ ...amtCell, background: BLUE_SOFT }}>
            <SlipFigure value={dedFooterValue} strong />
          </td>
        </tr>
        {extra.map((r) => (
          <tr key={`after-${r.label}`} style={{ background: "#fff" }}>
            <td style={{ ...nameCell, background: "#fff" }}>{r.label}</td>
            <td style={{ ...amtCell, background: "#fff" }}>
              <SlipFigure value={r.amount ?? 0} />
            </td>
            <td style={{ ...nameCell, background: "#fff", ...split }}>{"\u00a0"}</td>
            <td style={{ ...amtCell, background: "#fff" }}>{"\u00a0"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Amount on the LWP sheet. Negatives read as 1,868.70- (minus after the
 * paise). The dash is drawn, not typed: a font hyphen was captured as "~".
 * The sign sits in a fixed slot so every decimal lines up.
 */
function SlipFigure({ value, strong = false, tilde = false }) {
  const n = parseSlipAmount(value);
  if (salaryFiguresHidden()) return n == null ? "—" : MASKED_SECRET;
  if (n == null) return "—";
  const showTilde = Boolean(tilde);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "flex-end",
        width: "100%",
        whiteSpace: "nowrap",
        fontFamily: "Arial, Helvetica, sans-serif",
        fontWeight: strong ? 700 : 400,
        fontSize: 10.5,
        fontVariantNumeric: "tabular-nums",
        fontVariantLigatures: "none",
        letterSpacing: 0,
        color: INK,
      }}
    >
      <span style={{ letterSpacing: 0, fontWeight: strong ? 700 : 400 }}>{formatInrAmount(Math.abs(n))}</span>
      {showTilde ? (
        <span style={{ fontWeight: 400, marginLeft: 1, fontSize: 10.5 }}>~</span>
      ) : (
      <span
        aria-hidden={n >= 0}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "flex-start",
          width: 9,
          flex: "0 0 9px",
          height: 12,
          marginLeft: 1,
        }}
      >
        {n < 0 ? <SlipMinus /> : null}
      </span>
      )}
    </span>
  );
}

/** Solid hyphen after the figure. No "-" character, so PDF capture cannot turn it into "~". */
function SlipMinus() {
  return (
    <svg width="7" height="12" viewBox="0 0 7 12" aria-hidden="true" style={{ display: "block" }}>
      <rect x="0" y="5.15" width="6.5" height="1.7" fill={INK} />
    </svg>
  );
}

/** Prev. adj. days. The hyphen is the same weight as the number. */
function SignedDays({ value }) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const text =
    Math.abs(abs - Math.round(abs)) < 1e-6 ? String(Math.round(abs)) : String(Math.round(abs * 10) / 10);
  return (
    <span style={{ fontWeight: 400, fontVariantNumeric: "tabular-nums" }}>
      {n < 0 ? "-" : ""}
      {text}
    </span>
  );
}

function visibleAmountRows(rows, allowNegative = false) {
  return (rows || []).filter((r) => {
    if (!r?.label) return false;
    if (r.label === "Net Salary") return parseSlipAmount(r.amount) != null;
    const n = parseSlipAmount(r.amount);
    if (n == null) return false;
    return allowNegative ? n !== 0 : n > 0;
  });
}

function MoneyTable({ title, rows, footerLabel, footerValue, afterFooter = null, whiteHeader }) {
  const extraRows = Array.isArray(afterFooter) ? afterFooter.filter((r) => r && r.label) : [];
  return (
    <table
      className="erp-table-exempt"
      style={{
        width: "100%",
        borderCollapse: "collapse",
        border: `1px solid ${LINE}`,
        fontSize: 10.5,
        fontFamily: "Arial, Helvetica, sans-serif",
      }}
    >
      <thead>
        <tr style={{ background: BLUE, ...whiteHeader }}>
          <th
            style={{
              ...whiteHeader,
              textAlign: "left",
              padding: "7px 10px",
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              fontSize: 9,
              border: `1px solid ${LINE}`,
            }}
          >
            {title}
          </th>
          <th
            style={{
              ...whiteHeader,
              textAlign: "right",
              padding: "7px 10px",
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              fontSize: 9,
              border: `1px solid ${LINE}`,
              width: "34%",
            }}
          >
            Amount (₹)
          </th>
        </tr>
      </thead>
      <tbody>
        {rows
          .filter((r) => r?.label && (parseSlipAmount(r.amount) != null))
          .filter((r) => {
            const n = parseSlipAmount(r.amount);
            return r.label === "Net Salary" || (n != null && n > 0);
          })
          .map((r, i) => (
          <tr key={`${r.label}-${i}`} style={{ background: i % 2 === 0 ? "#fff" : BLUE_ROW }}>
            <td
              style={{
                border: `1px solid ${LINE}`,
                padding: "7px 10px",
                color: MUTED,
                fontWeight: 400,
              }}
            >
              {r.label}
            </td>
            <td
              style={{
                border: `1px solid ${LINE}`,
                padding: "7px 10px",
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
                color: INK,
                fontWeight: 400,
              }}
            >
              {money2(r.amount)}
            </td>
          </tr>
        ))}
        <tr style={{ background: BLUE_SOFT }}>
          <td
            style={{
              border: `1px solid ${LINE}`,
              padding: "8px 10px",
              fontWeight: 600,
              color: BLUE,
              fontSize: 10.5,
            }}
          >
            {footerLabel}
          </td>
          <td
            style={{
              border: `1px solid ${LINE}`,
              padding: "8px 10px",
              textAlign: "right",
              fontVariantNumeric: "tabular-nums",
              fontWeight: 600,
              color: INK,
              fontSize: 10.5,
            }}
          >
            {money2(footerValue)}
          </td>
        </tr>
        {extraRows.map((r) => (
          <tr key={`after-${r.label}`} style={{ background: "#fff" }}>
            <td
              style={{
                border: `1px solid ${LINE}`,
                padding: "8px 10px",
                fontWeight: 500,
                color: MUTED,
                fontSize: 10.5,
              }}
            >
              {r.label}
            </td>
            <td
              style={{
                border: `1px solid ${LINE}`,
                padding: "8px 10px",
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
                fontWeight: 500,
                color: INK,
                fontSize: 10.5,
              }}
            >
              {money2(r.amount ?? 0)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Read a slip amount. Payroll sheets sometimes store a cut as "1,868.70-" or "~1868.70".
 * Those become a normal negative number so the slip never prints a tilde.
 */
function parseSlipAmount(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  let s = String(v).trim().replace(/₹/g, "").replace(/,/g, "").replace(/\s+/g, "");
  if (!s || s === "—" || s === "-" || s === "~" || s === "–" || s === "−") return null;
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/[-~–−]$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  if (/^[-~–−]/.test(s)) {
    neg = true;
    s = s.slice(1);
  }
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

function normalizeMoneyRow(row) {
  if (!row?.label) return null;
  const amount = parseSlipAmount(row.amount ?? row.earned ?? row.value);
  if (amount == null || amount === 0) return null;
  return { label: String(row.label).trim(), amount };
}

/** ASCII digits only — a unicode minus was rendering as "~" on the LWP slip. */
function formatInrAmount(n) {
  const neg = n < 0;
  const [intRaw, dec] = Math.abs(n).toFixed(2).split(".");
  let grouped = intRaw;
  if (intRaw.length > 3) {
    const last3 = intRaw.slice(-3);
    const rest = intRaw.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = `${rest},${last3}`;
  }
  return `${neg ? "-" : ""}${grouped}.${dec}`;
}

function money2(v) {
  const n = parseSlipAmount(v);
  if (salaryFiguresHidden()) return n == null ? "—" : MASKED_SECRET;
  if (n == null) return "—";
  return formatInrAmount(n);
}

function firstFilled(...values) {
  for (const value of values) {
    const text = value == null ? "" : String(value).trim();
    if (text && text !== "—" && text !== "Not linked" && text !== "Not applicable") return text;
  }
  return "";
}

function displayOrFallback(value, fallback) {
  if (value == null || String(value).trim() === "" || String(value).trim() === "—") return fallback;
  return String(value).trim();
}

function formatLongDate(isoOrDate) {
  if (!isoOrDate) return "—";
  const s = String(isoOrDate).trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let d;
  if (ymd) d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  else d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
