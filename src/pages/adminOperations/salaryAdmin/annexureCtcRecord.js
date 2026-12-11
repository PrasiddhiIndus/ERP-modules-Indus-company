/**
 * Annexure-I CTC records on top of admin_salary_structures (current) and
 * admin_salary_structure_revisions (history). Pure helpers: engine result ↔ record,
 * history with Effective To, and the payroll-line inputs used by Salary Processing.
 */

import {
  CATEGORY_APPRENTICE,
  CATEGORY_CONSULTANT,
  CATEGORY_EXISTING_CONFIRMED,
  CATEGORY_EXISTING_CONTRACT,
  CATEGORY_NEW_EMPLOYEE_CONTRACT,
  CATEGORY_NEW_JOINER_NEW_SCHEME,
  CATEGORY_NEW_PROBATION,
  CATEGORY_PROBATION_TO_CONFIRMED,
  CATEGORY_VOUCHER_EMPLOYEE,
  EXTRA_PART_A,
  INPUT_TAKE_HOME,
  STATUS_CONFIRMED,
  STATUS_PROBATION,
  annexurePaValue,
  extraComponentKey,
  normalizeExtraComponents,
  normalizeScheme,
  normalizeSkill,
  normalizeStatus,
  round2,
  schemeLabel,
  sumExtraComponents,
} from "./ctcEngine";

export const ANNEXURE_STRUCTURE_VERSION = "annexure_2026";
/** Simplified Create CTC — Net Salary only (voucher / consultant / apprentice). */
export const TAKE_HOME_STRUCTURE_VERSION = "take_home_net";

export const CATEGORY_OPTIONS = Object.freeze([
  { value: CATEGORY_EXISTING_CONFIRMED, label: "Existing / Confirmed" },
  { value: CATEGORY_EXISTING_CONTRACT, label: "Existing / Contract" },
  { value: CATEGORY_NEW_PROBATION, label: "New Employee / Probation" },
  { value: CATEGORY_NEW_EMPLOYEE_CONTRACT, label: "New Employee / Contract" },
  { value: CATEGORY_NEW_JOINER_NEW_SCHEME, label: "New Joiner / New Scheme" },
  { value: CATEGORY_PROBATION_TO_CONFIRMED, label: "Probation → Confirmed" },
  { value: CATEGORY_VOUCHER_EMPLOYEE, label: "Voucher Employee" },
  { value: CATEGORY_CONSULTANT, label: "Consultant" },
  { value: CATEGORY_APPRENTICE, label: "Apprentice" },
]);

export const TAKE_HOME_CATEGORIES = Object.freeze([
  CATEGORY_VOUCHER_EMPLOYEE,
  CATEGORY_CONSULTANT,
  CATEGORY_APPRENTICE,
]);

export function isTakeHomeCategory(category) {
  return TAKE_HOME_CATEGORIES.includes(category);
}

/** Consultant P. Days cannot be entered above a calendar month. */
export const MAX_CONSULTANT_P_DAYS = 31;

/**
 * Consultant full-pay threshold: present days at or above this get the full monthly amount.
 * Below this, pay is cut on the pay month’s full calendar days (Dahej-style, Sundays included).
 */
export const CONSULTANT_FULL_PAY_MIN_DAYS = 15;

/**
 * Consultant P. Days stored on the CTC (legacy / display). 0 when not a consultant.
 * Pay uses {@link CONSULTANT_FULL_PAY_MIN_DAYS} + calendar month — not this as the cut divisor.
 */
export function consultantPayableDays(row) {
  if (!row || row.employee_category !== CATEGORY_CONSULTANT) return 0;
  const n = Number(row.consultant_p_days);
  if (Number.isFinite(n) && n > 0) return n;
  // Consultant with no stored P. Days still uses the 15-day full-pay rule.
  return CONSULTANT_FULL_PAY_MIN_DAYS;
}

/** First consultant P. Days found on the line, its computed copy, or its CTC snapshot. */
export function consultantPayableDaysFromSources(...sources) {
  const category = sources.map((s) => s?.employee_category).find((v) => v != null && v !== "");
  if (category !== CATEGORY_CONSULTANT) return 0;
  for (const source of sources) {
    const n = Number(source?.consultant_p_days);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return CONSULTANT_FULL_PAY_MIN_DAYS;
}

/**
 * Consultant earned amount (before money rounding).
 * - Present ≥ 15 → full monthly amount
 * - Present &lt; 15 → full × present ÷ calendarDays (complete month, Sundays included — same as Dahej)
 * `monthDays` must be the pay month’s calendar length (e.g. Nov → 30, Dec → 31).
 * Returns null when monthDays is missing/invalid.
 */
export function consultantEarnedAmount(
  fullAmount,
  presentDays,
  monthDays,
  fullPayMinDays = CONSULTANT_FULL_PAY_MIN_DAYS
) {
  const month = Number(monthDays);
  if (!Number.isFinite(month) || month <= 0) return null;
  const full = Number(fullAmount);
  if (!Number.isFinite(full) || full === 0) return 0;
  const k = Number(presentDays);
  if (!Number.isFinite(k) || k <= 0) return 0;
  const minRaw = Number(fullPayMinDays);
  const minDays =
    Number.isFinite(minRaw) && minRaw > 0 ? minRaw : CONSULTANT_FULL_PAY_MIN_DAYS;
  if (k + 1e-9 >= minDays) return full;
  return (full / month) * k;
}

function consultantPDaysPayload(category, raw) {
  if (category !== CATEGORY_CONSULTANT) return {};
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_CONSULTANT_P_DAYS) return {};
  return { consultant_p_days: n };
}

export function isTakeHomeStructure(row) {
  if (!row) return false;
  return (
    row.structure_version === TAKE_HOME_STRUCTURE_VERSION ||
    row.input_basis === INPUT_TAKE_HOME ||
    Boolean(row.take_home_only)
  );
}

export const REVISION_TYPE_OPTIONS = Object.freeze([
  { value: "initial", label: "Initial" },
  { value: "increment", label: "Increment" },
  { value: "confirmation", label: "Confirmation" },
  { value: "scheme_change", label: "Scheme Change" },
  { value: "correction", label: "Correction" },
  { value: "custom", label: "Custom" },
]);

export function categoryLabel(value) {
  return CATEGORY_OPTIONS.find((o) => o.value === value)?.label || "—";
}

export function revisionTypeLabel(value) {
  return REVISION_TYPE_OPTIONS.find((o) => o.value === value)?.label || "—";
}

export function statusLabel(status) {
  return normalizeStatus(status) === STATUS_CONFIRMED ? "Confirmed" : "Probation";
}

export function skillLabel(skill) {
  return normalizeSkill(skill) === "semi_skilled" ? "Semi-skilled" : "Skilled";
}

export function isAnnexureRecord(row) {
  return row?.structure_version === ANNEXURE_STRUCTURE_VERSION && !isTakeHomeStructure(row);
}

/**
 * Create CTC → Take Home path. Stores Net Salary only; no statutory breakup.
 * Used for Voucher Employee / Consultant / Apprentice when Take Home is selected.
 */
export function takeHomeToStructurePayload(netSalary, meta = {}) {
  const net = round2(netSalary);
  const category = meta.category || null;
  return {
    structure_version: TAKE_HOME_STRUCTURE_VERSION,
    employee_level: "office",
    basic_mode: "custom",
    hra_mode: "custom",
    emp_esic_mode: "custom",
    er_esic_mode: "custom",
    leave_encash_mode: "custom",
    gratuity_mode: "custom",
    gross_monthly: net,
    basic_monthly: 0,
    hra_monthly: 0,
    special_allowance_monthly: 0,
    conveyance_monthly: 0,
    stat_bonus_monthly: 0,
    medical_allowance_monthly: 0,
    perf_incentive_enabled: false,
    perf_incentive_monthly: 0,
    extra_components_json: [],
    emp_pf_monthly: 0,
    pf_wage_monthly: 0,
    pt_monthly: 0,
    emp_esic_monthly: 0,
    emp_esic_applicable: false,
    take_home_monthly: net,
    esic_enabled: false,
    esic_ceiling: null,
    esic_emp_rate_pct: null,
    esic_er_rate_pct: null,
    esic_eligible: false,
    er_pf_monthly: 0,
    er_esic_monthly: 0,
    er_esic_applicable: false,
    gratuity_monthly: 0,
    leave_encash_monthly: 0,
    mediclaim_enabled: false,
    mediclaim_monthly: 0,
    ex_gratia_monthly: 0,
    lic_enabled: false,
    lic_monthly: 0,
    special_perf_bonus_enabled: false,
    special_perf_bonus_monthly: 0,
    bonus_monthly: 0,
    total_b_monthly: 0,
    ctc_monthly: net,
    ctc_annual: round2(net * 12),
    pa_overrides_json: {},
    formula_overrides_json: {},
    declared: true,
    wef_date: meta.wefDate,
    revision_reason: meta.reason || "Take Home net salary",
    revision_type: meta.revisionType || null,
    skill_category: normalizeSkill(meta.skill),
    salary_scheme: normalizeScheme(meta.scheme),
    employee_status: normalizeStatus(meta.status) || STATUS_PROBATION,
    employee_category: category,
    salary_band: null,
    input_basis: INPUT_TAKE_HOME,
    input_amount: net,
    rule_version_id: null,
    validation_status: null,
    is_custom: false,
    custom_overrides_json: {},
    system_values_json: {},
    date_of_birth: meta.employee?.date_of_birth || null,
    date_of_joining: meta.employee?.date_of_joining || null,
    ...consultantPDaysPayload(category, meta.consultantPDays),
    ...voucherPayloadFromMeta(meta),
  };
}

/** Standalone voucher fields for CTC save (never added into CTC totals). */
export function voucherPayloadFromMeta(meta = {}) {
  const on = Boolean(meta.generateVoucher);
  const amount = round2(meta.voucherAmount);
  return {
    generate_voucher: on,
    voucher_amount: on && amount > 0 ? amount : null,
  };
}

/** Whether Generate voucher is on for a CTC / line / slip row. */
export function hasGenerateVoucher(row) {
  if (!row) return false;
  const flag =
    row.generate_voucher ??
    row.computed_json?.generate_voucher ??
    row.source_snapshot_json?.generate_voucher ??
    row._structure?.generate_voucher;
  return flag === true || flag === 1 || flag === "true";
}

/**
 * Fixed monthly voucher entered on CTC (not P.Days-adjusted).
 * Prefer voucher_full on payroll lines; fall back to CTC voucher_amount.
 */
export function readVoucherFull(row) {
  if (!row) return 0;
  const on =
    hasGenerateVoucher(row) ||
    hasGenerateVoucher(row._structure) ||
    hasGenerateVoucher(row.computed_json) ||
    hasGenerateVoucher(row.source_snapshot_json);
  if (!on) return 0;
  const candidates = [
    row.voucher_full,
    row.computed_json?.voucher_full,
    row.source_snapshot_json?.voucher_full,
    row._structure?.voucher_amount,
  ];
  for (const raw of candidates) {
    const amount = Number(raw);
    if (Number.isFinite(amount) && amount > 0) return amount;
  }
  const processed =
    row.voucher_processed ??
    row.computed_json?.voucher_processed ??
    row.source_snapshot_json?.voucher_processed;
  // CTC structure, or legacy payroll before voucher_full existed (unprocessed stored full in voucher_amount).
  if (processed !== true && processed !== 1 && processed !== "true") {
    const amount = Number(
      row.voucher_amount ??
        row.computed_json?.voucher_amount ??
        row.source_snapshot_json?.voucher_amount
    );
    if (Number.isFinite(amount) && amount > 0) return amount;
  }
  return 0;
}

/** Payable voucher on slip/sheet — only after Voucher tab Process (else 0). */
export function readVoucherAmount(row) {
  if (!row) return 0;
  if (!hasGenerateVoucher(row)) return 0;
  const processed =
    row.voucher_processed ??
    row.computed_json?.voucher_processed ??
    row.source_snapshot_json?.voucher_processed;
  if (processed === false || processed === 0 || processed === "false") return 0;
  // Unprocessed payroll lines keep voucher_amount at 0; CTC structures have no processed flag.
  if (processed == null && (row.present_days != null || row.gross_wages != null || row.pay_month_key)) {
    return 0;
  }
  const raw =
    row.voucher_amount ??
    row.computed_json?.voucher_amount ??
    row.source_snapshot_json?.voucher_amount;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

/** Fixed voucher × present ÷ working days (whole rupees). */
export function prorateVoucherByPresentDays(fixedAmount, presentDays, workingDays) {
  const full = Number(fixedAmount);
  const k = Number(presentDays);
  const td = Number(workingDays);
  if (!Number.isFinite(full) || full <= 0) return 0;
  if (!Number.isFinite(k) || k <= 0 || !Number.isFinite(td) || td <= 0) return 0;
  if (Math.abs(k - td) < 1e-6) return Math.round(full);
  return Math.round((full / td) * k);
}

/** Snapshot fields for salary lines — payable stays 0 until Voucher tab Process. */
export function voucherLineSnapFromStructure(structure, { processed = false, presentDays, workingDays } = {}) {
  const on = Boolean(structure?.generate_voucher);
  const full = on ? Number(structure?.voucher_amount) || 0 : 0;
  if (!on || full <= 0) {
    return {
      generate_voucher: false,
      voucher_full: null,
      voucher_amount: 0,
      voucher_processed: false,
    };
  }
  const earned = processed
    ? prorateVoucherByPresentDays(full, presentDays, workingDays)
    : 0;
  return {
    generate_voucher: true,
    voucher_full: full,
    voucher_amount: earned,
    voucher_processed: Boolean(processed),
  };
}

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

/** CTC record (current row or archived snapshot) → Annexure row values (monthly). */
export function recordToComponents(row) {
  if (!row) return null;
  const extras = normalizeExtraComponents(row.extra_components_json);
  const extraValues = {};
  for (const c of extras) extraValues[extraComponentKey(c.id)] = c.monthly;
  return {
    ...(extras.length ? { extra_components: extras, ...extraValues } : {}),
    basic: n(row.basic_monthly),
    hra: n(row.hra_monthly),
    conveyance: n(row.conveyance_monthly),
    bonus: n(row.stat_bonus_monthly),
    medical: n(row.medical_allowance_monthly),
    special: n(row.special_allowance_monthly),
    perf_incentive: row.perf_incentive_enabled ? n(row.perf_incentive_monthly) : 0,
    gross: n(row.gross_monthly),
    ee_pf: n(row.emp_pf_monthly),
    pt: n(row.pt_monthly),
    ee_esic: n(row.emp_esic_monthly),
    take_home: n(row.take_home_monthly),
    er_pf: n(row.er_pf_monthly),
    er_esic: n(row.er_esic_monthly),
    mediclaim: n(row.mediclaim_monthly),
    leave_encashment: n(row.leave_encash_monthly),
    gratuity: n(row.gratuity_monthly),
    ex_gratia: n(row.ex_gratia_monthly),
    total_b: n(row.total_b_monthly),
    ctc: n(row.ctc_monthly),
    band: row.salary_band ?? null,
  };
}

/**
 * Engine result → CTC record payload. Earlier-structure lines (LIC, Special Performance Bonus,
 * Part B bonus, per-employee formulas) are cleared on new records.
 */
export function resultToStructurePayload(result, meta) {
  const r = (v) => round2(v);
  const rules = meta.rules || {};
  return {
    structure_version: ANNEXURE_STRUCTURE_VERSION,
    employee_level: "office",
    basic_mode: result.overrides?.basic != null ? "custom" : "auto",
    hra_mode: result.overrides?.hra != null ? "custom" : "percent_40",
    emp_esic_mode: "auto",
    er_esic_mode: "auto",
    leave_encash_mode: "auto",
    gratuity_mode: "auto",
    gross_monthly: r(result.gross),
    basic_monthly: r(result.basic),
    hra_monthly: r(result.hra),
    special_allowance_monthly: r(result.special),
    conveyance_monthly: r(result.conveyance),
    stat_bonus_monthly: r(result.bonus),
    medical_allowance_monthly: r(result.medical),
    perf_incentive_enabled: n(result.perf_incentive) > 0,
    perf_incentive_monthly: n(result.perf_incentive) > 0 ? r(result.perf_incentive) : 0,
    extra_components_json: normalizeExtraComponents(result.extra_components),
    emp_pf_monthly: r(result.ee_pf),
    pf_wage_monthly: r(result.pf_wage),
    pt_monthly: r(result.pt),
    emp_esic_monthly: r(result.ee_esic),
    emp_esic_applicable: result.ee_esic > 0,
    take_home_monthly: r(result.take_home),
    esic_enabled: true,
    esic_ceiling: n(rules.ESIC_THRESHOLD),
    esic_emp_rate_pct: n(rules.EE_ESIC_PCT),
    esic_er_rate_pct: n(rules.ER_ESIC_PCT),
    esic_eligible: result.ee_esic > 0,
    er_pf_monthly: r(result.er_pf),
    er_esic_monthly: r(result.er_esic),
    er_esic_applicable: result.er_esic > 0,
    gratuity_monthly: r(result.gratuity),
    leave_encash_monthly: r(result.leave_encashment),
    mediclaim_enabled: n(result.mediclaim) > 0,
    mediclaim_monthly: r(result.mediclaim),
    ex_gratia_monthly: r(result.ex_gratia),
    lic_enabled: false,
    lic_monthly: 0,
    special_perf_bonus_enabled: false,
    special_perf_bonus_monthly: 0,
    bonus_monthly: 0,
    total_b_monthly: r(result.total_b),
    ctc_monthly: r(result.ctc),
    ctc_annual: r(annexurePaValue(result, "ctc")),
    pa_overrides_json: {},
    formula_overrides_json: {},
    declared: true,
    wef_date: meta.wefDate,
    revision_reason: meta.reason || null,
    revision_type: meta.revisionType || null,
    skill_category: normalizeSkill(result.skill),
    salary_scheme: normalizeScheme(meta.scheme),
    employee_status: result.status,
    employee_category: meta.category || null,
    salary_band: result.band,
    input_basis: result.input_basis,
    input_amount: r(result.input_amount),
    rule_version_id: meta.ruleVersionId || null,
    validation_status: result.validation?.code || null,
    is_custom: Boolean(result.is_custom),
    custom_overrides_json: result.is_custom ? roundMap(result.overrides) : {},
    system_values_json: result.is_custom ? roundMap(result.system_values) : {},
    date_of_birth: meta.employee?.date_of_birth || null,
    date_of_joining: meta.employee?.date_of_joining || null,
    ...consultantPDaysPayload(meta.category, meta.consultantPDays),
    ...voucherPayloadFromMeta(meta),
  };
}

function roundMap(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) out[k] = round2(v);
  return out;
}

function toDay(d) {
  const s = String(d || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function dayBefore(iso) {
  const s = toDay(iso);
  if (!s) return null;
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * All CTC records for an employee, newest first, with Effective From / To.
 * `structure` is the current row with `revisions` (archived versions) attached.
 */
export function buildCtcHistory(structure) {
  if (!structure?.declared) return [];
  const { revisions, ...current } = structure;
  const rows = [
    { ...current, __key: `cur_${current.id || "local"}`, __current: true },
    ...(Array.isArray(revisions) ? revisions : []).map((rev, i) => ({
      ...rev,
      __key: `rev_${rev.id || i}`,
      __current: false,
    })),
  ];
  const sorted = rows
    .map((row) => ({ ...row, effective_from: toDay(row.wef_date) }))
    .sort((a, b) => {
      if (a.__current !== b.__current) return a.__current ? -1 : 1;
      const af = a.effective_from || "";
      const bf = b.effective_from || "";
      if (af !== bf) return af < bf ? 1 : -1;
      return (Number(b.revision_no) || 0) - (Number(a.revision_no) || 0);
    });
  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i];
    if (row.__current) {
      row.effective_to = null;
      continue;
    }
    const newer = sorted[i - 1];
    const computed = newer ? dayBefore(newer.effective_from) : null;
    const replaced = Boolean(computed && row.effective_from && computed < row.effective_from);
    row.effective_to = toDay(row.effective_to) || (replaced ? null : computed);
    row.replaced = replaced && !toDay(row.effective_to);
  }
  return sorted;
}

export function historyRowSummary(row) {
  const takeHome = isTakeHomeStructure(row);
  const annex = isAnnexureRecord(row);
  return {
    key: row.__key,
    current: Boolean(row.__current),
    effective_from: row.effective_from,
    effective_to: row.effective_to,
    revision_type: takeHome
      ? "Take Home"
      : annex
        ? revisionTypeLabel(row.revision_type)
        : "Earlier structure",
    gross: n(row.gross_monthly),
    ctc: n(row.ctc_monthly),
    take_home: n(row.take_home_monthly),
    status: takeHome || annex ? statusLabel(row.employee_status) : "—",
    scheme: takeHome ? "Take Home" : annex ? schemeLabel(row.salary_scheme) : "—",
    band: annex ? row.salary_band : null,
    is_custom: annex && Boolean(row.is_custom),
    annexure: annex,
    take_home_only: takeHome,
    reason: row.revision_reason || "",
    row,
  };
}

// ─── Salary Processing ──────────────────────────────────────────────────────

/** Full-month values Salary Processing needs from the current CTC record. */
export function annexureLineInputs(structure) {
  if (!structure || structure.declared === false) return null;
  const versioned = isAnnexureRecord(structure);
  const conveyance = n(structure.conveyance_monthly);
  const bonus = n(structure.stat_bonus_monthly);
  const medical = n(structure.medical_allowance_monthly);
  const exGratia = n(structure.ex_gratia_monthly);
  const pfWage = n(structure.pf_wage_monthly);
  const perfIncentive = structure.perf_incentive_enabled ? n(structure.perf_incentive_monthly) : 0;
  const extras = normalizeExtraComponents(structure.extra_components_json);
  const partASum =
    n(structure.basic_monthly) +
    n(structure.hra_monthly) +
    n(structure.special_allowance_monthly) +
    conveyance +
    bonus +
    medical +
    sumExtraComponents(extras, EXTRA_PART_A);
  // Records saved before Performance Incentive moved to Part B carry it inside Gross.
  const perfIncentiveInGross = perfIncentive > 0 && n(structure.gross_monthly) >= partASum + perfIncentive - 0.5;
  const hasBreakup = conveyance > 0 || bonus > 0 || medical > 0 || exGratia > 0 || pfWage > 0;
  if (!versioned && !hasBreakup) return null;
  return {
    structure_version: ANNEXURE_STRUCTURE_VERSION,
    conveyance_full: n(structure.conveyance_monthly),
    stat_bonus_full: n(structure.stat_bonus_monthly),
    medical_full: n(structure.medical_allowance_monthly),
    ...(perfIncentive > 0
      ? { perf_incentive_full: perfIncentive, perf_incentive_part_b: !perfIncentiveInGross }
      : {}),
    ...(extras.length ? { extra_components: extras } : {}),
    ee_pf_full: n(structure.emp_pf_monthly),
    pf_wage_full: n(structure.pf_wage_monthly) || n(structure.basic_monthly),
    ee_esic_full: n(structure.emp_esic_monthly),
    pt_full: n(structure.pt_monthly),
    er_pf_full: n(structure.er_pf_monthly),
    er_esic_full: n(structure.er_esic_monthly),
    scheme: structure.salary_scheme || null,
    status: structure.employee_status || null,
    band: structure.salary_band ?? null,
    is_custom: Boolean(structure.is_custom),
    wef_date: structure.wef_date || null,
  };
}

export function annexureFromLine(line) {
  const cj = line?.computed_json && typeof line.computed_json === "object" ? line.computed_json : {};
  const snap =
    line?.source_snapshot_json && typeof line.source_snapshot_json === "object"
      ? line.source_snapshot_json
      : {};
  const ax = cj.annexure || snap.annexure;
  return ax && ax.structure_version === ANNEXURE_STRUCTURE_VERSION ? ax : null;
}
