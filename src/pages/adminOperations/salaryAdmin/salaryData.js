/**
 * Salary Admin — CTC formulas + persistence helpers.
 * Persist via public admin_salary_* tables (see salaryDb.js).
 *
 * PART A (monthly; P.A. = monthly × 12):
 * - Gross — master input; drives Auto Basic / HRA / Special
 * - Basic — Auto: MAX(50% of Gross, ₹15,000) · Custom: manual (helper / negotiated)
 * - HRA — Auto: 40% of Basic · Custom: fixed manual amount
 * - Special Allowance — system: Gross − Basic − HRA (floored at ₹0, never editable)
 * - Employee PF / P.Tax / Bonus / Mediclaim / LIC — editable placeholders (pending separate sign-off)
 * - Employee ESIC = Basic × emp% if Gross ≤ configurable ceiling and Basic ≤ ₹21,000 (else 0)
 * - TAKE HOME = Gross − Emp PF − P.Tax − Emp ESIC
 *
 * PART B:
 * - Employer PF — manual placeholder
 * - Employer ESIC = Basic × er% under the same conditions as Employee ESIC (else 0)
 * - Gratuity — Auto: Basic × 4.81% (Govt.) · Custom: manual
 * - Mediclaim — manual amount, only when Basic > ₹21,000 (ESIC-covered employees get 0)
 * - Leave Encashment / Bonus / LIC — placeholders
 * - Special Performance bonus (variable-annually) — optional checkbox + amount
 *
 * CTC (Monthly) = Gross + Total (B) · CTC (Annual) = CTC Monthly × 12
 *
 * Monthly Salary Processing reads saved Basic / HRA / Special / ESIC from the CTC
 * record (does not re-derive Part A). Earnings prorate by attendance; ESIC
 * eligibility still checks the full monthly Gross on the CTC record.
 */

import {
  dbFetchSalaryStructureMap,
  dbGetRevisionCount,
  dbGetSalaryRevisions,
  dbGetSalaryStructure,
  dbReviseSalaryStructure,
  dbSaveSalaryStructure,
} from "./salaryDb";
import { isPeopleSalaryKey } from "./salarySubject";
import {
  ANNEXURE_STRUCTURE_VERSION,
  CONSULTANT_FULL_PAY_MIN_DAYS,
  consultantEarnedAmount,
  consultantPayableDays,
} from "./annexureCtcRecord";
import { CATEGORY_CONSULTANT } from "./ctcEngine";
import { maskAmountText } from "./salaryPrivacy";

/** @deprecated Legacy browser key — kept only for one-time migration into admin_salary. */
const STORAGE_KEY = "admin_salary_ctc_ui_v1";

export const PF_WAGE_CAP = 15000;
export const EMP_PF_RATE = 0.12;
export const ER_PF_RATE = 0.13;

/** Office-level Basic floor (Auto mode). */
export const BASIC_SLAB_MIN = 15000;
/** Auto Basic share of Gross. */
export const BASIC_GROSS_PERCENT = 50;

/** Default ESIC eligibility ceiling on monthly Gross (configurable per CTC). */
export const DEFAULT_ESIC_CEILING = 41999;
/** @deprecated Prefer DEFAULT_ESIC_CEILING — same value family for older imports. */
export const EMP_ESIC_GROSS_THRESHOLD = DEFAULT_ESIC_CEILING;
/** @deprecated Single ceiling now applies to both parties. */
export const ER_ESIC_GROSS_THRESHOLD = DEFAULT_ESIC_CEILING;
/** @deprecated Use DEFAULT_ESIC_CEILING. */
export const ESIC_GROSS_THRESHOLD = DEFAULT_ESIC_CEILING;

/** Basic at or below this gets ESIC and no Mediclaim; above it, Mediclaim and no ESIC. */
export const ESIC_BASIC_LIMIT = 21000;

export function mediclaimApplicable(basicMonthly) {
  return round0(basicMonthly) > ESIC_BASIC_LIMIT;
}

export const DEFAULT_EMP_ESIC_RATE_PCT = 0.75;
export const DEFAULT_ER_ESIC_RATE_PCT = 3.25;
/** Decimal forms kept for older imports. */
export const EMP_ESIC_RATE = DEFAULT_EMP_ESIC_RATE_PCT / 100;
export const ER_ESIC_RATE = DEFAULT_ER_ESIC_RATE_PCT / 100;

export const PT_AMOUNT = 200;
export const PT_GROSS_MIN = 12000;
export const GRATUITY_RATE = 0.0481;
export const LEAVE_ENCASH_DAYS = 26;
export const LEAVE_ENCASH_MONTHS = 7 / 12;

/** @deprecated Legacy fixed HRA sheet expression (kept for old drafts). */
export const HRA_FIXED = Object.freeze({
  a: 1000,
  b: 2120,
  c: 16,
  d: 62,
});

/** Component entry modes. */
export const MODE_AUTO = "auto";
export const MODE_CUSTOM = "custom";

/** HRA entry modes (aliases for saved drafts). */
export const HRA_MODE_PERCENT = "percent_40";
export const HRA_MODE_CUSTOM = "custom";
export const HRA_PERCENT = 40;

/** Employee level — UX default for Basic mode only. */
export const EMP_LEVEL_OFFICE = "office";
export const EMP_LEVEL_HELPER = "helper";

/** Round money to 2 decimal places (paisa). Formula rates are unchanged. */
export function roundPa(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

/**
 * Money rounding used by CTC calc helpers.
 * Keeps up to 2 decimals so monthly/P.A. entries like 1000.50 are preserved.
 * Does not change % rates, caps, or formula structure.
 */
function round0(n) {
  const x = Number(n);
  if (!Number.isFinite(x) || x === 0) return 0;
  const cleaned = Math.round(x * 1e6) / 1e6;
  return roundPa(cleaned);
}

/**
 * Parse a monthly money input — decimals allowed (e.g. 1000.50, .50).
 * Null if empty/invalid.
 */
export function parseRupeeInput(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(String(raw).replace(/,/g, "").trim());
  if (!Number.isFinite(n)) return null;
  return roundPa(n);
}

/** Parse a percentage / decimal setting (null if empty/invalid). */
export function parseRateInput(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(String(raw).replace(/%/g, "").trim());
  if (!Number.isFinite(n)) return null;
  return n;
}

export function formatINR(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const masked = maskAmountText(value);
  if (masked) return masked;
  const n = roundPa(value);
  const hasDec = Math.abs(n % 1) > 1e-9;
  return `₹${n.toLocaleString("en-IN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: hasDec ? 2 : 0,
  })}`;
}

/**
 * Parse a P.A. input — allows decimals (e.g. 480030.50, .50, 30).
 * Null if empty/invalid. Does not write back into monthly.
 */
export function parsePaInput(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(String(raw).replace(/,/g, "").trim());
  if (!Number.isFinite(n)) return null;
  return roundPa(n);
}

/** Format P.A. amounts; shows decimals only when present. */
export function formatPA(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const masked = maskAmountText(value);
  if (masked) return masked;
  const n = roundPa(value);
  const hasDec = Math.abs(n % 1) > 1e-9;
  return `₹${n.toLocaleString("en-IN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: hasDec ? 2 : 0,
  })}`;
}

/**
 * Format dates for salary UI. Date-only (YYYY-MM-DD) uses local calendar day
 * so W.E.F. never shifts by one day in IST / other offsets.
 */
export function formatSalaryDate(isoOrDate) {
  if (isoOrDate == null || isoOrDate === "") return "—";
  const s = String(isoOrDate).trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (ymd) {
    const d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    if (Number.isNaN(d.getTime())) return s;
    return d.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/**
 * Auto P.A. from monthly (monthly × 12). Unchanged formula —
 * manual P.A. overrides live only in the CTC sheet UI and never reverse into monthly.
 */
export function paFromMonthly(monthly) {
  if (monthly == null || monthly === "") return null;
  return roundPa(Number(monthly) * 12);
}

/** Today's date as YYYY-MM-DD for date inputs (W.E.F.). */
export function todayInputDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function currentCompensationYear(date = new Date()) {
  const y = date.getFullYear();
  const start = date.getMonth() >= 3 ? y : y - 1;
  return `${start}-${start + 1}`;
}

function readLegacyStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeLegacyStore(store) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store || {}));
}

/** True when PostgREST / Postgres reports salary CTC tables missing. */
function isSalaryDbUnavailable(err) {
  const msg = String(err?.message || err?.details || err?.hint || "");
  const code = String(err?.code || "");
  return /PGRST205|PGRST204|42P01|does not exist|Could not find the table|relation .* does not exist|schema cache/i.test(
    `${code} ${msg}`
  );
}

/**
 * Persist CTC in browser when DB tables are not available yet.
 * Same shape as DB UI rows so getSalaryStructure / revise still work.
 */
function saveLegacySalaryStructure(employeeMasterId, payload, { revise = false, meta = {} } = {}) {
  const key = String(employeeMasterId);
  const store = readLegacyStore();
  const prev = store[key] && typeof store[key] === "object" ? store[key] : {};
  const revisions = Array.isArray(prev.revisions) ? [...prev.revisions] : [];
  let revision_count = Number(prev.revision_count) || revisions.length || 0;

  if (revise && prev.declared) {
    revision_count += 1;
    const {
      revisions: _r,
      revision_count: _rc,
      id: _id,
      ...archived
    } = prev;
    revisions.unshift({
      ...archived,
      revision_no: revision_count,
      revised_at: new Date().toISOString(),
      wef_date: prev.wef_date || null,
      revision_reason: prev.revision_reason || null,
      superseded_wef: prev.wef_date || null,
    });
  }

  const nowIso = new Date().toISOString();
  const next = {
    ...payload,
    employee_master_id: key,
    declared: true,
    wef_date: meta.wef_date ?? payload.wef_date ?? null,
    revision_reason: (meta.reason && String(meta.reason).trim()) || payload.revision_reason || null,
    revision_count,
    revisions,
    created_at: prev.created_at || prev.updated_at || nowIso,
    updated_at: nowIso,
    __local: true,
  };
  store[key] = next;
  writeLegacyStore(store);
  return next;
}

/**
 * One-time: copy localStorage CTC drafts into admin_salary when DB has no row yet.
 * Safe to call repeatedly; skips employees that already have a declared structure.
 */
export async function migrateLegacySalaryStructuresToDb() {
  const store = readLegacyStore();
  const ids = Object.keys(store).filter((id) => !isPeopleSalaryKey(id));
  if (ids.length === 0) return { migrated: 0 };

  let migrated = 0;
  for (const id of ids) {
    const row = store[id];
    if (!row?.declared) continue;
    try {
      const existing = await dbGetSalaryStructure(id, { withRevisions: false });
      if (existing?.id) continue;
      await dbSaveSalaryStructure(id, { ...row, declared: true });
      migrated += 1;
    } catch (err) {
      console.warn("Salary Admin: legacy CTC migrate skipped for", id, err);
    }
  }
  return { migrated };
}

function loadLegacyStructureMap() {
  const store = readLegacyStore();
  const map = new Map();
  for (const [id, row] of Object.entries(store)) {
    if (isPeopleSalaryKey(id)) continue;
    if (row && typeof row === "object" && row.declared) {
      map.set(String(id), row);
    }
  }
  return map;
}

/**
 * Prefer DB CTC when present; always fill gaps from local CTC saves
 * (Employee Master Save CTC → Salary Processing tables).
 */
export async function fetchSalaryStructureMap({ withRevisions = false } = {}) {
  const map = loadLegacyStructureMap();

  try {
    await migrateLegacySalaryStructuresToDb();
  } catch (err) {
    console.warn("Salary Admin: legacy migrate failed", err);
  }

  try {
    const dbMap = await dbFetchSalaryStructureMap({ withRevisions });
    for (const [id, row] of dbMap.entries()) {
      if (!row || typeof row !== "object") continue;
      if (!withRevisions) {
        map.set(String(id), row);
        continue;
      }
      const local = map.get(String(id));
      const dbRevs = Array.isArray(row.revisions) ? row.revisions : [];
      const localRevs = Array.isArray(local?.revisions) ? local.revisions : [];
      map.set(String(id), {
        ...row,
        revisions: dbRevs.length ? dbRevs : localRevs,
      });
    }
  } catch (err) {
    console.warn("Salary Admin: DB map failed, using local CTC store", err);
  }

  return map;
}

function yyyyMmFromDate(value) {
  if (value == null || value === "") return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function stripStructureRevisions(structure) {
  if (!structure || typeof structure !== "object") return structure;
  const { revisions: _revs, ...rest } = structure;
  return rest;
}

/** Annexure-I columns of the current CTC record; an earlier-structure revision must not inherit them. */
const ANNEXURE_ONLY_COLUMNS = [
  "skill_category",
  "salary_scheme",
  "employee_status",
  "employee_category",
  "salary_band",
  "input_basis",
  "input_amount",
  "rule_version_id",
  "validation_status",
  "is_custom",
  "custom_overrides_json",
  "system_values_json",
  "revision_type",
  "conveyance_monthly",
  "stat_bonus_monthly",
  "medical_allowance_monthly",
  "ex_gratia_monthly",
  "pf_wage_monthly",
  "consultant_p_days",
];

function baseForRevision(structure, rev) {
  const base = stripStructureRevisions(structure);
  if (rev.structure_version === ANNEXURE_STRUCTURE_VERSION) return base;
  const out = { ...base };
  for (const key of ANNEXURE_ONLY_COLUMNS) delete out[key];
  return out;
}

/**
 * CTC in force for a pay month: latest version whose W.E.F. is on or before that month.
 * A September revision must not change July processing.
 */
export function resolveStructureForPayMonth(structure, year, month) {
  if (!structure || structure.declared === false) return null;
  const y = Number(year);
  const m = Number(month);
  if (!Number.isFinite(y) || m < 1 || m > 12) return structure;
  const payYm = `${y}-${String(m).padStart(2, "0")}`;

  const entries = [
    {
      start: yyyyMmFromDate(structure.wef_date) || "0000-00",
      rank: 1,
      row: stripStructureRevisions(structure),
    },
  ];
  for (const rev of Array.isArray(structure.revisions) ? structure.revisions : []) {
    if (!rev) continue;
    const start =
      yyyyMmFromDate(rev.wef_date) || yyyyMmFromDate(rev.superseded_wef) || "0000-00";
    entries.push({
      start,
      rank: 0,
      row: {
        ...baseForRevision(structure, rev),
        ...rev,
        structure_version: rev.structure_version ?? null,
        declared: rev.declared !== false,
        employee_master_id: structure.employee_master_id,
        consultant_p_days: rev.consultant_p_days ?? null,
      },
    });
  }

  const eligible = entries.filter((e) => e.start <= payYm && e.row?.declared !== false);
  if (!eligible.length) {
    // Sole declared CTC whose W.E.F. is after this pay month (common when WEF defaults to
    // "today" while Salary Processing opens on the previous month): still use it so the
    // roster does not show everyone as "CTC missing" until the month dropdown is changed.
    // When revision history exists, keep strict W.E.F. gating (null) so a future raise
    // cannot rewrite an earlier month that has no covering version.
    const revs = Array.isArray(structure.revisions) ? structure.revisions : [];
    if (revs.length === 0) {
      return {
        ...stripStructureRevisions(structure),
        declared: true,
        employee_master_id: structure.employee_master_id,
      };
    }
    return null;
  }
  eligible.sort((a, b) => {
    if (a.start !== b.start) return a.start < b.start ? -1 : 1;
    return (a.rank || 0) - (b.rank || 0);
  });
  const picked = eligible[eligible.length - 1].row;
  return {
    ...picked,
    declared: true,
    employee_master_id: structure.employee_master_id,
  };
}

/** Declared CTC map resolved to the version that applied in this pay month (plus voucher-only rows). */
export async function fetchSalaryStructureMapForMonth(year, month) {
  const map = await fetchSalaryStructureMap({ withRevisions: true });
  const resolved = new Map();
  for (const [id, structure] of map.entries()) {
    const asOf = resolveStructureForPayMonth(structure, year, month);
    if (asOf?.declared) {
      const hasAsOfVoucher = Boolean(asOf.generate_voucher) && Number(asOf.voucher_amount) > 0;
      const hasRootVoucher = Boolean(structure?.generate_voucher) && Number(structure?.voucher_amount) > 0;
      resolved.set(
        String(id),
        !hasAsOfVoucher && hasRootVoucher
          ? { ...asOf, generate_voucher: true, voucher_amount: Number(structure.voucher_amount) }
          : asOf
      );
    } else if (structure?.generate_voucher && Number(structure?.voucher_amount) > 0) {
      resolved.set(String(id), { ...structure, declared: false });
    }
  }
  return resolved;
}

export async function getSalaryStructure(employeeMasterId) {
  if (employeeMasterId == null) return null;
  const legacy = readLegacyStore()[String(employeeMasterId)];
  try {
    const row = await dbGetSalaryStructure(employeeMasterId, { withRevisions: true });
    if (row?.declared) {
      // Prefer DB amounts; keep local revision trail if DB has none yet
      const dbRevs = Array.isArray(row.revisions) ? row.revisions : [];
      const localRevs = Array.isArray(legacy?.revisions) ? legacy.revisions : [];
      if (dbRevs.length === 0 && localRevs.length > 0) {
        return {
          ...row,
          revisions: localRevs,
          revision_count: Math.max(
            Number(row.revision_count) || 0,
            Number(legacy?.revision_count) || localRevs.length
          ),
        };
      }
      return row;
    }
    if (legacy?.declared) return legacy;
    return row || (legacy && typeof legacy === "object" ? legacy : null);
  } catch (err) {
    console.warn("Salary Admin: DB get structure failed, trying local CTC", err);
  }
  return legacy && typeof legacy === "object" ? legacy : null;
}

/**
 * First-time CTC save. Does not create a revision entry.
 * If a structure already exists, prefer reviseSalaryStructure.
 * Always mirrors to local store so Salary Processing can read CTC even if DB is down.
 * Falls back to local-only when salary CTC tables are not set up yet.
 */
export async function saveSalaryStructure(employeeMasterId, payload) {
  const body = { ...payload, declared: true };
  try {
    const saved = await dbSaveSalaryStructure(employeeMasterId, body);
    try {
      saveLegacySalaryStructure(employeeMasterId, { ...body, ...saved, declared: true }, { revise: false });
    } catch (mirrorErr) {
      console.warn("Salary Admin: local CTC mirror failed", mirrorErr);
    }
    return saved;
  } catch (err) {
    if (!isSalaryDbUnavailable(err)) throw err;
    console.warn("Salary Admin: DB save unavailable, using local store", err);
    return saveLegacySalaryStructure(employeeMasterId, body, { revise: false });
  }
}

/**
 * Revise an existing CTC: archives the current structure, then saves the new one.
 * @param {string|number} employeeMasterId
 * @param {object} payload — new CTC fields
 * @param {{ reason?: string, wef_date?: string }} [meta]
 */
export async function reviseSalaryStructure(employeeMasterId, payload, meta = {}) {
  const body = { ...payload, declared: true };
  try {
    const saved = await dbReviseSalaryStructure(employeeMasterId, body, meta);
    try {
      saveLegacySalaryStructure(employeeMasterId, { ...body, ...saved, declared: true }, { revise: true, meta });
    } catch (mirrorErr) {
      console.warn("Salary Admin: local CTC revise mirror failed", mirrorErr);
    }
    return saved;
  } catch (err) {
    if (!isSalaryDbUnavailable(err)) throw err;
    console.warn("Salary Admin: DB revise unavailable, using local store", err);
    return saveLegacySalaryStructure(employeeMasterId, body, { revise: true, meta });
  }
}

/** Revision history newest-first (archived versions only). Prefer DB; fall back to local CTC store. */
export async function getSalaryRevisions(employeeMasterId) {
  const legacy = readLegacyStore()[String(employeeMasterId)];
  const localRevs = Array.isArray(legacy?.revisions) ? legacy.revisions : [];
  try {
    const rows = await dbGetSalaryRevisions(employeeMasterId);
    if (Array.isArray(rows) && rows.length > 0) return rows;
    return localRevs;
  } catch (err) {
    console.warn("Salary Admin: DB revisions failed", err);
    return localRevs;
  }
}

export async function getRevisionCount(employeeMasterId) {
  try {
    return await dbGetRevisionCount(employeeMasterId);
  } catch {
    const legacy = readLegacyStore()[String(employeeMasterId)];
    if (!legacy) return 0;
    return Number(legacy.revision_count) || (Array.isArray(legacy.revisions) ? legacy.revisions.length : 0);
  }
}

/** @deprecated Legacy fixed HRA monthly. Prefer hraFromBasic / resolveHraMonthly. */
export function hraFixedMonthly() {
  return round0(HRA_FIXED.a + HRA_FIXED.b + HRA_FIXED.c - HRA_FIXED.d);
}

/** Normalize Basic / HRA mode to auto | custom. */
export function normalizeComponentMode(mode) {
  if (mode === MODE_CUSTOM || mode === HRA_MODE_CUSTOM) return MODE_CUSTOM;
  if (mode === HRA_MODE_PERCENT || mode === MODE_AUTO) return MODE_AUTO;
  return MODE_AUTO;
}

/** Normalize saved / UI HRA mode (keeps percent_40 alias for drafts). */
export function normalizeHraMode(mode) {
  return normalizeComponentMode(mode) === MODE_CUSTOM
    ? HRA_MODE_CUSTOM
    : HRA_MODE_PERCENT;
}

export function normalizeEmployeeLevel(level) {
  return level === EMP_LEVEL_HELPER ? EMP_LEVEL_HELPER : EMP_LEVEL_OFFICE;
}

/** Default Basic mode for an employee level (UX default only). */
export function defaultBasicModeForLevel(level) {
  return normalizeEmployeeLevel(level) === EMP_LEVEL_HELPER
    ? MODE_CUSTOM
    : MODE_AUTO;
}

/** Basic (Auto) = MAX(50% of Gross, ₹15,000). */
export function basicFromGross(grossMonthly) {
  const gross = round0(grossMonthly);
  if (gross <= 0) return 0;
  return round0(Math.max((gross * BASIC_GROSS_PERCENT) / 100, BASIC_SLAB_MIN));
}

/** HRA = 40% of Basic (whole rupees). */
export function hraFromBasic(basicMonthly) {
  const basic = round0(basicMonthly);
  if (basic <= 0) return 0;
  return round0((basic * HRA_PERCENT) / 100);
}

/**
 * Resolve Basic monthly from mode.
 * @param {{ basicMode?: string, grossMonthly?: number, basicMonthly?: number|null }} opts
 */
export function resolveBasicMonthly({
  basicMode = MODE_AUTO,
  grossMonthly = 0,
  basicMonthly = null,
} = {}) {
  if (normalizeComponentMode(basicMode) === MODE_CUSTOM) {
    if (basicMonthly == null || basicMonthly === "") return 0;
    return round0(basicMonthly);
  }
  return basicFromGross(grossMonthly);
}

/**
 * Resolve HRA monthly from mode.
 * @param {{ hraMode?: string, basicMonthly?: number, hraMonthly?: number|null }} opts
 */
export function resolveHraMonthly({
  hraMode = HRA_MODE_PERCENT,
  basicMonthly = 0,
  hraMonthly = null,
} = {}) {
  if (normalizeComponentMode(hraMode) === MODE_CUSTOM) {
    if (hraMonthly == null || hraMonthly === "") return 0;
    return round0(hraMonthly);
  }
  return hraFromBasic(basicMonthly);
}

/** Special Allowance = Gross − Basic − HRA (floored at 0). */
export function specialFromParts(grossMonthly, basicMonthly, hraMonthly) {
  const raw = round0(grossMonthly) - round0(basicMonthly) - round0(hraMonthly);
  return {
    special: Math.max(0, raw),
    raw,
    exceedsGross: raw < 0,
  };
}

export function suggestedEmpPf(basicMonthly) {
  const pfBase = Math.min(round0(basicMonthly), PF_WAGE_CAP);
  return round0((pfBase * 12) / 100);
}

export function suggestedErPf(basicMonthly) {
  const pfBase = Math.min(round0(basicMonthly), PF_WAGE_CAP);
  return round0((pfBase * 13) / 100);
}

export function suggestedPfFromBasic(basicMonthly) {
  const basic = round0(basicMonthly);
  return {
    basic,
    empPf: suggestedEmpPf(basic),
    erPf: suggestedErPf(basic),
  };
}

export function leaveEncashFromBasic(basicMonthly) {
  const basic = round0(basicMonthly);
  if (basic <= 0) return 0;
  return round0((basic * 7) / (LEAVE_ENCASH_DAYS * 12));
}

/** Auto Gratuity monthly = Basic × 4.81% (Govt. rules accrual). */
export function gratuityFromBasic(basicMonthly) {
  const basic = round0(basicMonthly);
  if (basic <= 0) return 0;
  return round0((basic * 481) / 10000);
}

/**
 * Resolve Gratuity monthly from mode.
 * Auto: Govt. formula from Basic · Custom: manual amount.
 */
export function resolveGratuityMonthly({
  gratuityMode = MODE_AUTO,
  basicMonthly = 0,
  gratuityMonthly = null,
} = {}) {
  if (normalizeComponentMode(gratuityMode) === MODE_CUSTOM) {
    if (gratuityMonthly == null || gratuityMonthly === "") return 0;
    return round0(gratuityMonthly);
  }
  return gratuityFromBasic(basicMonthly);
}

/**
 * Resolve Leave Encashment monthly from mode.
 * Auto: company policy formula from Basic · Custom: manual amount.
 */
export function resolveLeaveEncashMonthly({
  leaveEncashMode = MODE_AUTO,
  basicMonthly = 0,
  leaveEncashMonthly = null,
} = {}) {
  if (normalizeComponentMode(leaveEncashMode) === MODE_CUSTOM) {
    if (leaveEncashMonthly == null || leaveEncashMonthly === "") return 0;
    return round0(leaveEncashMonthly);
  }
  return leaveEncashFromBasic(basicMonthly);
}

/**
 * Resolve ESIC settings from args / saved structure (configurable, not hardcoded).
 */
export function resolveEsicSettings({
  esicEnabled = true,
  esicCeiling = null,
  esicEmpRatePct = null,
  esicErRatePct = null,
} = {}) {
  const ceiling =
    esicCeiling != null && esicCeiling !== ""
      ? round0(esicCeiling)
      : DEFAULT_ESIC_CEILING;
  const empPct =
    esicEmpRatePct != null && esicEmpRatePct !== ""
      ? Number(esicEmpRatePct)
      : DEFAULT_EMP_ESIC_RATE_PCT;
  const erPct =
    esicErRatePct != null && esicErRatePct !== ""
      ? Number(esicErRatePct)
      : DEFAULT_ER_ESIC_RATE_PCT;
  return {
    esic_enabled: Boolean(esicEnabled),
    esic_ceiling: Number.isFinite(ceiling) && ceiling > 0 ? ceiling : DEFAULT_ESIC_CEILING,
    esic_emp_rate_pct: Number.isFinite(empPct) && empPct > 0 ? empPct : DEFAULT_EMP_ESIC_RATE_PCT,
    esic_er_rate_pct: Number.isFinite(erPct) && erPct > 0 ? erPct : DEFAULT_ER_ESIC_RATE_PCT,
  };
}

/**
 * ESIC on Basic when Gross is within the ceiling and Basic ≤ ESIC_BASIC_LIMIT (BRD + prototype).
 * Eligibility uses full monthly Gross and Basic — never attendance-prorated amounts.
 * Auto mode uses the formula; Custom mode uses the manual amount, except Basic above the limit is always 0.
 */
export function computeEsicOnBasic({
  grossMonthly = 0,
  basicMonthly = 0,
  eligibilityBasicMonthly = null,
  esicEnabled = true,
  esicCeiling = DEFAULT_ESIC_CEILING,
  esicEmpRatePct = DEFAULT_EMP_ESIC_RATE_PCT,
  esicErRatePct = DEFAULT_ER_ESIC_RATE_PCT,
  empEsicMode = MODE_AUTO,
  erEsicMode = MODE_AUTO,
  empEsicMonthly = null,
  erEsicMonthly = null,
} = {}) {
  const settings = resolveEsicSettings({
    esicEnabled,
    esicCeiling,
    esicEmpRatePct,
    esicErRatePct,
  });
  const gross = round0(grossMonthly);
  const basic = round0(basicMonthly);
  const basicOverLimit = mediclaimApplicable(eligibilityBasicMonthly ?? basicMonthly);
  const eligible =
    settings.esic_enabled && gross > 0 && gross <= settings.esic_ceiling && !basicOverLimit;
  const autoEmp = eligible
    ? round0((basic * settings.esic_emp_rate_pct) / 100)
    : 0;
  const autoEr = eligible
    ? round0((basic * settings.esic_er_rate_pct) / 100)
    : 0;

  const empMode = normalizeComponentMode(empEsicMode);
  const erMode = normalizeComponentMode(erEsicMode);
  const empEsic =
    basicOverLimit
      ? 0
      : empMode === MODE_CUSTOM
        ? empEsicMonthly != null && empEsicMonthly !== ""
          ? round0(empEsicMonthly)
          : 0
        : autoEmp;
  const erEsic =
    basicOverLimit
      ? 0
      : erMode === MODE_CUSTOM
        ? erEsicMonthly != null && erEsicMonthly !== ""
          ? round0(erEsicMonthly)
          : 0
        : autoEr;

  return {
    ...settings,
    esic_eligible: eligible,
    esic_basic_over_limit: basicOverLimit,
    emp_esic_mode: empMode,
    er_esic_mode: erMode,
    emp_esic_monthly: empEsic,
    er_esic_monthly: erEsic,
    emp_esic_auto_monthly: autoEmp,
    er_esic_auto_monthly: autoEr,
    // Applicable for display: auto uses eligibility; custom is applicable when amount > 0 or eligibility
    emp_esic_applicable: !basicOverLimit && (empMode === MODE_CUSTOM ? empEsic > 0 || eligible : eligible),
    er_esic_applicable: !basicOverLimit && (erMode === MODE_CUSTOM ? erEsic > 0 || eligible : eligible),
  };
}

/**
 * Compute Part A / Part B / CTC.
 * Gross is the master input when provided; legacy drafts without Gross
 * still work via Basic + HRA + Special.
 */
export function computeCtcStructure({
  grossMonthly = null,
  basicMonthly = 0,
  specialAllowanceMonthly = null,
  empPfMonthly = null,
  erPfMonthly = null,
  ptMonthly = null,
  bonusMonthly = null,
  mediclaimEnabled = false,
  mediclaimMonthly = null,
  licEnabled = false,
  licMonthly = null,
  basicMode = MODE_AUTO,
  hraMode = HRA_MODE_PERCENT,
  hraMonthly = null,
  employeeLevel = EMP_LEVEL_OFFICE,
  esicEnabled = true,
  esicCeiling = null,
  esicEmpRatePct = null,
  esicErRatePct = null,
  empEsicMode = MODE_AUTO,
  erEsicMode = MODE_AUTO,
  empEsicMonthly = null,
  erEsicMonthly = null,
  leaveEncashMode = MODE_AUTO,
  leaveEncashMonthly = null,
  gratuityMode = MODE_AUTO,
  gratuityMonthly = null,
  specialPerfBonusEnabled = false,
  specialPerfBonusMonthly = null,
} = {}) {
  const bMode = normalizeComponentMode(basicMode);
  const hMode = normalizeComponentMode(hraMode);
  const leaveMode = normalizeComponentMode(leaveEncashMode);
  const gratMode = normalizeComponentMode(gratuityMode);
  const level = normalizeEmployeeLevel(employeeLevel);

  const hasGrossInput =
    grossMonthly != null && grossMonthly !== "" && Number(grossMonthly) > 0;
  let gross = hasGrossInput ? round0(grossMonthly) : 0;

  const basic = resolveBasicMonthly({
    basicMode: bMode,
    grossMonthly: hasGrossInput ? gross : 0,
    basicMonthly,
  });

  const hra = resolveHraMonthly({
    hraMode: hMode,
    basicMonthly: basic,
    hraMonthly,
  });

  let special;
  let structureWarn = null;
  let structureInvalid = false;

  if (hasGrossInput) {
    const parts = specialFromParts(gross, basic, hra);
    special = parts.special;
    if (parts.exceedsGross) {
      structureInvalid = true;
      structureWarn =
        `Basic (${formatINR(basic)}) + HRA (${formatINR(hra)}) exceed Gross (${formatINR(gross)}). ` +
        `Special allowance is floored at ₹0 — raise Gross or lower Basic / HRA before saving.`;
    }
  } else {
    // Legacy path: Gross derived from components (pre–Gross-master drafts)
    special = round0(specialAllowanceMonthly ?? 0);
    gross = basic + hra + special;
  }

  if (gross <= 0 && basic <= 0 && special <= 0 && hra <= 0) {
    return emptyCtcStructure();
  }

  const empPf =
    empPfMonthly != null && empPfMonthly !== ""
      ? round0(empPfMonthly)
      : suggestedEmpPf(basic);
  const erPf =
    erPfMonthly != null && erPfMonthly !== ""
      ? round0(erPfMonthly)
      : suggestedErPf(basic);

  const esic = computeEsicOnBasic({
    grossMonthly: gross,
    basicMonthly: basic,
    esicEnabled,
    esicCeiling,
    esicEmpRatePct,
    esicErRatePct,
    empEsicMode,
    erEsicMode,
    empEsicMonthly,
    erEsicMonthly,
  });

  const pt =
    ptMonthly != null && ptMonthly !== ""
      ? round0(ptMonthly)
      : gross >= PT_GROSS_MIN
        ? PT_AMOUNT
        : 0;

  const takeHome = gross - empPf - pt - esic.emp_esic_monthly;

  const gratuity = resolveGratuityMonthly({
    gratuityMode: gratMode,
    basicMonthly: basic,
    gratuityMonthly,
  });
  const leaveEncash = resolveLeaveEncashMonthly({
    leaveEncashMode: leaveMode,
    basicMonthly: basic,
    leaveEncashMonthly,
  });
  const bonus =
    bonusMonthly != null && bonusMonthly !== "" ? round0(bonusMonthly) : 0;
  const mediclaimAllowed = mediclaimApplicable(basic);
  const mediclaim =
    mediclaimAllowed && mediclaimEnabled && mediclaimMonthly != null && mediclaimMonthly !== ""
      ? round0(mediclaimMonthly)
      : 0;
  const lic =
    licEnabled && licMonthly != null && licMonthly !== ""
      ? round0(licMonthly)
      : 0;
  const specialPerfBonus =
    specialPerfBonusEnabled &&
    specialPerfBonusMonthly != null &&
    specialPerfBonusMonthly !== ""
      ? round0(specialPerfBonusMonthly)
      : 0;

  const totalB =
    erPf +
    esic.er_esic_monthly +
    gratuity +
    leaveEncash +
    mediclaim +
    lic +
    specialPerfBonus +
    bonus;
  const ctcMonthly = gross + totalB;
  const ctcAnnual = paFromMonthly(ctcMonthly);

  return {
    employee_level: level,
    basic_mode: bMode,
    basic_monthly: basic,
    hra_mode: hMode === MODE_CUSTOM ? HRA_MODE_CUSTOM : HRA_MODE_PERCENT,
    hra_monthly: hra,
    special_allowance_monthly: special,
    gross_monthly: gross,
    structure_warn: structureWarn,
    structure_invalid: structureInvalid,
    emp_pf_monthly: empPf,
    pt_monthly: pt,
    emp_esic_monthly: esic.emp_esic_monthly,
    emp_esic_mode: esic.emp_esic_mode,
    emp_esic_applicable: esic.emp_esic_applicable,
    esic_enabled: esic.esic_enabled,
    esic_ceiling: esic.esic_ceiling,
    esic_emp_rate_pct: esic.esic_emp_rate_pct,
    esic_er_rate_pct: esic.esic_er_rate_pct,
    esic_eligible: esic.esic_eligible,
    esic_basic_over_limit: esic.esic_basic_over_limit,
    take_home_monthly: takeHome,
    er_pf_monthly: erPf,
    er_esic_monthly: esic.er_esic_monthly,
    er_esic_mode: esic.er_esic_mode,
    er_esic_applicable: esic.er_esic_applicable,
    gratuity_mode: gratMode,
    gratuity_monthly: gratuity,
    leave_encash_mode: leaveMode,
    leave_encash_monthly: leaveEncash,
    mediclaim_enabled: Boolean(mediclaimEnabled),
    mediclaim_applicable: mediclaimAllowed,
    mediclaim_monthly: mediclaimEnabled ? mediclaim : 0,
    lic_enabled: Boolean(licEnabled),
    lic_monthly: licEnabled ? lic : 0,
    special_perf_bonus_enabled: Boolean(specialPerfBonusEnabled),
    special_perf_bonus_monthly: specialPerfBonusEnabled ? specialPerfBonus : 0,
    bonus_monthly: bonus,
    total_b_monthly: totalB,
    ctc_monthly: ctcMonthly,
    ctc_annual: ctcAnnual,
    declared: true,
  };
}

export function emptyCtcStructure() {
  return {
    employee_level: EMP_LEVEL_OFFICE,
    basic_mode: MODE_AUTO,
    basic_monthly: null,
    hra_mode: HRA_MODE_PERCENT,
    hra_monthly: null,
    special_allowance_monthly: null,
    gross_monthly: null,
    structure_warn: null,
    structure_invalid: false,
    emp_pf_monthly: null,
    pt_monthly: null,
    emp_esic_monthly: null,
    emp_esic_mode: MODE_AUTO,
    emp_esic_applicable: false,
    esic_enabled: true,
    esic_ceiling: DEFAULT_ESIC_CEILING,
    esic_emp_rate_pct: DEFAULT_EMP_ESIC_RATE_PCT,
    esic_er_rate_pct: DEFAULT_ER_ESIC_RATE_PCT,
    esic_eligible: false,
    esic_basic_over_limit: false,
    take_home_monthly: null,
    er_pf_monthly: null,
    er_esic_mode: MODE_AUTO,
    er_esic_monthly: null,
    er_esic_applicable: false,
    gratuity_mode: MODE_AUTO,
    gratuity_monthly: null,
    leave_encash_mode: MODE_AUTO,
    leave_encash_monthly: null,
    mediclaim_enabled: false,
    mediclaim_applicable: false,
    mediclaim_monthly: null,
    lic_enabled: false,
    lic_monthly: null,
    special_perf_bonus_enabled: false,
    special_perf_bonus_monthly: null,
    bonus_monthly: null,
    total_b_monthly: null,
    ctc_monthly: null,
    ctc_annual: null,
    declared: false,
  };
}

export function statutoryHelpText() {
  return (
    `Basic (Auto) = MAX(${BASIC_GROSS_PERCENT}% of Gross, ₹${BASIC_SLAB_MIN.toLocaleString("en-IN")})` +
    ` · HRA (Auto) = ${HRA_PERCENT}% of Basic` +
    ` · Special = Gross − Basic − HRA` +
    ` · ESIC on Basic when Gross ≤ ceiling and Basic ≤ ₹${ESIC_BASIC_LIMIT.toLocaleString("en-IN")}` +
    ` · Mediclaim only when Basic > ₹${ESIC_BASIC_LIMIT.toLocaleString("en-IN")}`
  );
}

export const DEFAULT_MONTH_DAYS = 26;

function sheetProrate(amount, presentDays, totalDays = DEFAULT_MONTH_DAYS) {
  const base = round0(amount);
  const k = Number(presentDays);
  const td = Number(totalDays) || DEFAULT_MONTH_DAYS;
  if (!Number.isFinite(k) || td <= 0 || base === 0) return 0;
  return round0((base * k) / td);
}

function structureIsConsultant(structure) {
  return (
    structure?.employee_category === CATEGORY_CONSULTANT || consultantPayableDays(structure) > 0
  );
}

/**
 * Working-day proration, or consultant rule:
 * ≥15 P.Days → full; below 15 → full × P.Days ÷ calendar month (totalDays).
 */
function earnMonth(amount, presentDays, totalDays, structure) {
  if (structureIsConsultant(structure)) {
    return round0(
      consultantEarnedAmount(amount, presentDays, totalDays, CONSULTANT_FULL_PAY_MIN_DAYS) ?? 0
    );
  }
  return sheetProrate(amount, presentDays, totalDays);
}

/** Professional tax on Gross W: ₹200 when Gross W ≥ ₹12,000, else ₹0. */
export function defaultPtForGross(grossWages) {
  return Number(grossWages) >= PT_GROSS_MIN ? PT_AMOUNT : 0;
}

function structureIsTakeHomeOnly(structure) {
  return (
    structure?.structure_version === "take_home_net" ||
    structure?.input_basis === "take_home" ||
    Boolean(structure?.take_home_only)
  );
}

/**
 * Monthly processing from saved CTC.
 * Part A amounts are read from the structure (not re-derived).
 * ESIC eligibility uses full monthly Gross on the CTC record.
 */
export function computeProcessingRow({
  structure,
  presentDays = DEFAULT_MONTH_DAYS,
  totalDays = DEFAULT_MONTH_DAYS,
  pfBasicOverride = null,
  ptOverride = null,
  loan = 0,
  salAdv = 0,
  unpaidPaid = 0,
  tds = 0,
} = {}) {
  const declared = Boolean(structure?.declared);
  if (declared && structureIsTakeHomeOnly(structure)) {
    // Monthly Net Salary rate; Gross / Net / Bank = rate × present ÷ working days.
    const net = round0(structure.take_home_monthly ?? structure.gross_monthly ?? structure.ctc_monthly ?? 0);
    const K = Number(presentDays);
    const TotalDays = Number(totalDays) || DEFAULT_MONTH_DAYS;
    const earned = earnMonth(net, Number.isFinite(K) ? K : 0, TotalDays, structure);
    return {
      declared: true,
      take_home_only: true,
      salary_rate: net,
      present_days: Number.isFinite(K) ? K : 0,
      total_days: TotalDays,
      pf_basic: 0,
      pf_earned_basic: 0,
      basic: 0,
      basic_earned: 0,
      hra: 0,
      special_allowance: 0,
      gross_wages: earned,
      emp_pf: 0,
      emp_esic: 0,
      pt: 0,
      loan: 0,
      sal_adv: 0,
      unpaid_paid: 0,
      tds: 0,
      total_ded: 0,
      net_salary: earned,
      bank: earned,
    };
  }
  const basicN = declared ? round0(structure.basic_monthly) : 0;
  const specialStored = declared ? round0(structure.special_allowance_monthly) : 0;
  const hraStored = declared
    ? round0(
        structure.hra_monthly ??
          resolveHraMonthly({
            hraMode: structure.hra_mode,
            basicMonthly: basicN,
            hraMonthly: structure.hra_monthly,
          })
      )
    : 0;
  const salaryRateJ = declared
    ? round0(structure.gross_monthly ?? basicN + hraStored + specialStored)
    : 0;

  const emptyExtras = {
    loan: round0(loan),
    sal_adv: round0(salAdv),
    unpaid_paid: round0(unpaidPaid),
    tds: round0(tds),
  };

  if (!declared || (salaryRateJ <= 0 && basicN <= 0)) {
    return {
      declared: false,
      salary_rate: null,
      present_days: presentDays,
      total_days: totalDays,
      pf_basic: null,
      pf_earned_basic: null,
      basic: null,
      basic_earned: null,
      hra: null,
      special_allowance: null,
      gross_wages: null,
      emp_pf: null,
      emp_esic: null,
      pt: null,
      ...emptyExtras,
      total_ded: null,
      net_salary: null,
      bank: null,
    };
  }

  const K = Number(presentDays);
  const TotalDays = Number(totalDays) || DEFAULT_MONTH_DAYS;

  const pfBasicL =
    pfBasicOverride != null && pfBasicOverride !== ""
      ? round0(pfBasicOverride)
      : Math.min(basicN, PF_WAGE_CAP);

  const pfEarnedM = earnMonth(pfBasicL, K, TotalDays, structure);
  const basicEarnedO = earnMonth(basicN, K, TotalDays, structure);
  const hraP = earnMonth(hraStored, K, TotalDays, structure);
  const specialQ = earnMonth(specialStored, K, TotalDays, structure);
  const grossWagesR = basicEarnedO + hraP + specialQ;
  const empPfS = round0((pfEarnedM * 12) / 100);

  // ESIC: eligibility from saved full monthly Gross; contribution on prorated Basic
  // using rates / ceiling stored on the CTC record.
  const fullGross = salaryRateJ;
  const esic = computeEsicOnBasic({
    grossMonthly: fullGross,
    basicMonthly: basicEarnedO,
    eligibilityBasicMonthly: basicN,
    esicEnabled: structure.esic_enabled !== false,
    esicCeiling: structure.esic_ceiling ?? DEFAULT_ESIC_CEILING,
    esicEmpRatePct: structure.esic_emp_rate_pct ?? DEFAULT_EMP_ESIC_RATE_PCT,
    esicErRatePct: structure.esic_er_rate_pct ?? DEFAULT_ER_ESIC_RATE_PCT,
    empEsicMode: structure.emp_esic_mode ?? MODE_AUTO,
    erEsicMode: structure.er_esic_mode ?? MODE_AUTO,
    empEsicMonthly: structure.emp_esic_monthly,
    erEsicMonthly: structure.er_esic_monthly,
  });
  const empEsicMode = normalizeComponentMode(structure.emp_esic_mode ?? MODE_AUTO);
  // Auto: already based on prorated Basic. Custom: prorate the saved monthly amount.
  const empEsicT =
    empEsicMode === MODE_CUSTOM
      ? earnMonth(esic.emp_esic_monthly, K, TotalDays, structure)
      : esic.emp_esic_monthly;

  const ptU =
    ptOverride != null && ptOverride !== ""
      ? round0(ptOverride)
      : defaultPtForGross(grossWagesR);

  const loanV = round0(loan);
  const salAdvW = round0(salAdv);
  const unpaidX = round0(unpaidPaid);
  const tdsY = round0(tds);
  const totalDedZ = empPfS + empEsicT + ptU + loanV + salAdvW + unpaidX + tdsY;
  const netAA = grossWagesR - totalDedZ;
  const bankAB = round0(netAA);

  return {
    declared: true,
    salary_rate: salaryRateJ,
    present_days: Number.isFinite(K) ? K : 0,
    total_days: TotalDays,
    pf_basic: pfBasicL,
    pf_earned_basic: pfEarnedM,
    basic: basicN,
    basic_earned: basicEarnedO,
    hra: hraP,
    special_allowance: specialQ,
    gross_wages: grossWagesR,
    emp_pf: empPfS,
    emp_esic: empEsicT,
    pt: ptU,
    loan: loanV,
    sal_adv: salAdvW,
    unpaid_paid: unpaidX,
    tds: tdsY,
    total_ded: totalDedZ,
    net_salary: netAA,
    bank: bankAB,
  };
}

export function processingHelpText() {
  return (
    `TotalDays = ${DEFAULT_MONTH_DAYS}. ` +
    `Prorate Basic / HRA / Special from saved CTC · PF = PF earned × 12% · ` +
    `ESIC eligibility from full monthly Gross on CTC · Net = Gross − deductions.`
  );
}

export function formatINRPlain(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const masked = maskAmountText(value);
  if (masked) return masked;
  const n = roundPa(value);
  const hasDec = Math.abs(n % 1) > 1e-9;
  return n.toLocaleString("en-IN", {
    maximumFractionDigits: 2,
    minimumFractionDigits: hasDec ? 2 : 0,
  });
}
