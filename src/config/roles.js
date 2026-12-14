/**
 * Role-based access: teams, roles, and module keys used for sidebar and route guards.
 * - Executive: team module + optional extra modules from profile; can view/edit within that scope (no approvals).
 * - Manager: team module + optional extra modules from profile; can view/edit and approve within that scope.
 * - Admin: dashboard + assigned team/extra modules; can approve workflows only inside those modules.
 * - Super Admin: full module access including User Management and software subscriptions.
 * - Fire Tender (`fireTender` routes): Super Admin tiers, or profile `team` / `allowed_modules` includes `fireTender`.
 * - IT/IS (`itIs` routes): Super Admin tiers, or profile `team` / `allowed_modules` includes `itIs`.
 * Users with a recognized role but no mapped team / modules / sub-modules get Settings only
 * (no privilege-by-omission). Missing/unrecognized role also gets Settings only.
 */

import { isStagingSupabaseProject } from '../lib/stagingProject';
import {
  canAccessSalaryAdmin,
  isSalaryAdminPath,
  SALARY_ADMIN_SUBMODULE_KEY,
  EMPLOYEE_MASTER_SUBMODULE_KEY,
  EMPLOYEE_MASTER_PATH_PREFIX,
} from '../pages/adminOperations/salaryAdmin/salaryAccess';
import {
  canAccessActivityLog,
  isActivityLogAppPath,
} from '../pages/adminOperations/activityLogAccess';
import {
  canAccessComplianceSection,
  canOpenCompliancePath,
  isCompliancePath,
  resolveComplianceSectionKey,
} from '../pages/compliance/payroll/complianceAccess';
import {
  HARDWARE_ACCESS_KEYS,
  HARDWARE_SUPPORT_PAGES,
  HARDWARE_SUPPORT_PARENT_KEY,
} from '../pages/itSupport/itSupportConstants';

export const ROLES = {
  EXECUTIVE: "executive",
  MANAGER: "manager",
  ADMIN: "admin",
  /** Super Admin (Management) */
  SUPER_ADMIN: "super_admin",
  /** Super Admin Pro (full access + bootstrap owner) */
  SUPER_ADMIN_PRO: "super_admin_pro",
};

const KNOWN_ROLES = new Set(Object.values(ROLES));

/**
 * Canonical role for routing / module guards (case-insensitive).
 * Returns null when missing or unrecognized — callers treat null like legacy "no role".
 */
export function normalizeAppRole(raw) {
  const r = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  if (!r) return null;
  if (r === "superadmin_pro" || r === "super_admin_pro") return ROLES.SUPER_ADMIN_PRO;
  if (r === "superadmin" || r === "super_admin") return ROLES.SUPER_ADMIN;
  if (r === "admin" || r === "hod") return ROLES.ADMIN;
  if (r === "manager") return ROLES.MANAGER;
  if (r === "executive") return ROLES.EXECUTIVE;
  if (KNOWN_ROLES.has(r)) return r;
  return null;
}

/** Role + team shape used by access helpers — normalizes role casing from profiles / metadata. */
export function normalizeAccessProfile(profile) {
  if (!profile || typeof profile !== "object") {
    return {
      role: null,
      team: profile?.team ?? null,
      allowed_modules: [],
      allowed_sub_modules: [],
      is_active: true,
    };
  }
  const role = normalizeAppRole(profile.role);
  return {
    role,
    team: profile.team ?? null,
    allowed_modules: parseAllowedModulesList(profile.allowed_modules),
    allowed_sub_modules: parseAllowedModulesList(profile.allowed_sub_modules),
    ...(profile.module_access_pending === true ? { module_access_pending: true } : {}),
    is_active: profile.is_active === false ? false : true,
  };
}

/**
 * Returns a Set of sub-module path prefixes that the user can access via allowed_sub_modules.
 * Only relevant when the full module is NOT in allowed_modules.
 *
 * Handles three cases:
 *   1. Standard 2-segment key (e.g. "hr.attendance") → adds pathPrefix from NAV_MODULE_TREE.
 *   2. Parent recruitment key "hr.calling-master" without full hr module →
 *      adds workflow tab paths (implies all non-admin, non-opt-in tabs).
 *      Opt-in tabs (e.g. hr.recruitment.referral) are never implied by the parent.
 *   3. 3-segment tab key (e.g. "hr.recruitment.candidates") without full hr module AND
 *      without the parent hr.calling-master key → adds only that tab's exact path.
 *   4. IEV Costing page key (e.g. "fireTender.costing.quotation") → that page's routes.
 *
 * REGRESSION GUARD (#2 from review):
 *   A user with team=hr OR "hr" in allowed_modules has the FULL hr module and does NOT
 *   need hr.* sub-module path expansion — they already pass isPathAllowed via MODULE_PATH_PREFIXES.
 *   Exception: team=hr with HR sections ticked (hasHrSectionScope) gets only those sections.
 *   Non-HR grants (e.g. finance.pl) must still expand so Finance routes are not blocked.
 */
export function getAccessibleSubModulePaths(profile, userMetadata = null) {
  const paths = collectSubModulePaths(profile, userMetadata);
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) {
    paths.add(PROJECTS_ENQUIRY_KPI_PATH);
    paths.add(FINANCE_MASTER_PO_AT_GLANCE_PATH);
    paths.add(PETTY_CASH_APP_PATH);
    paths.add(PNL_APP_PATH);
    for (const tabKey of ADMIN_RECRUITMENT_WORKFLOW_KEYS) {
      const tabPath = ADMIN_RECRUITMENT_TAB_PATHS[tabKey];
      if (tabPath) paths.add(tabPath);
    }
  }
  return paths;
}

function collectSubModulePaths(profile, userMetadata = null) {
  const subMods = getEffectiveAllowedSubModules(profile, userMetadata);
  if (!subMods.length) return new Set();

  const fullModuleKeys = new Set([
    resolveTeamModuleKey(profile?.team),
    ...normalizedAllowedModuleKeys(profile),
  ].filter(Boolean));
  if (hasHrSectionScope(profile, userMetadata)) fullModuleKeys.delete("hr");
  if (hasAdminSectionScope(profile, userMetadata)) fullModuleKeys.delete("admin");

  // If user has the full "hr" module, skip hr.* expansion — those routes are already
  // covered by MODULE_PATH_PREFIXES["hr"]. Still expand non-HR sub-modules (e.g. finance.pl).
  const hasFullHr = fullModuleKeys.has("hr");
  const hasFullAdmin = fullModuleKeys.has("admin");
  const restrictRecruitment = hasRecruitmentTabRestrictions(profile, userMetadata);

  const paths = new Set();

  let keysToExpand = subMods;
  if (hasFullHr && restrictRecruitment) {
    // Keep recruitment tab restrictions + any non-HR grants (finance, billing, …).
    const recruitmentKeys = getRecruitmentRestrictionKeys(profile, userMetadata);
    const nonHrSubs = subMods.filter((s) => !String(s).startsWith("hr."));
    keysToExpand = [...new Set([...recruitmentKeys, ...nonHrSubs])];
  } else if (hasFullHr && !restrictRecruitment) {
    keysToExpand = subMods.filter((s) => !String(s).startsWith("hr."));
  }
  // Full Admin covers /app/admin/* except opt-in Recruitment — always expand admin.recruitment*.
  if (hasFullAdmin) {
    keysToExpand = keysToExpand.filter((s) => {
      const key = String(s);
      if (!key.startsWith("admin.")) return true;
      if (isPettyCashKey(key)) return true; // explicit-only, never implied by full Admin
      return key === ADMIN_RECRUITMENT_SUBMODULE_KEY || key.startsWith(`${ADMIN_RECRUITMENT_SUBMODULE_KEY}.`);
    });
  }

  if (!keysToExpand.length) return new Set();

  for (const subKey of keysToExpand) {
    const parts = subKey.split(".");
    const moduleKey = parts[0];

    // Enquiry Master page keys (projects.enquiry.<page>) → that page's routes only.
    // Expanded even with the full Projects module so opt-in pages (KPI) are recorded.
    if (parts.length === 3 && parts[0] === "projects" && parts[1] === "enquiry") {
      const page = PROJECTS_ENQUIRY_PAGES.find((p) => p.value === subKey);
      page?.paths.forEach((p) => paths.add(p));
      continue;
    }

    // Contract Management page keys (projects.po.<page>) → that page's routes only.
    if (parts.length === 3 && parts[0] === "projects" && parts[1] === "po") {
      const page = PROJECTS_CONTRACT_PAGES.find((p) => p.value === subKey);
      page?.paths.forEach((p) => paths.add(p));
      continue;
    }

    // Petty Cash is explicit-only — expand every admin.petty-cash[.*] grant, even with full Admin.
    if (isPettyCashKey(subKey)) {
      paths.add(PETTY_CASH_APP_PATH);
      continue;
    }

    // Task Allotment Master Access opens no route by itself (independent of page access).
    if (subKey === TASK_ALLOTMENT_MASTER_KEY) continue;

    // Probation View All opens no route by itself — ProbationReviewsGuard / RPC decide access.
    if (subKey === PROBATION_VIEW_ALL_KEY) continue;

    // Master PO At Glance is opt-in — expand even when the user already has full Finance.
    if (subKey === FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY) {
      paths.add(FINANCE_MASTER_PO_AT_GLANCE_PATH);
      continue;
    }

    // Skip if user has full top-level module access — already covered by MODULE_PATH_PREFIXES.
    // Exception: Admin Recruitment is opt-in and must expand even with full Admin.
    if (!hasFullHr && fullModuleKeys.has(moduleKey)) {
      const isAdminRecruitmentGrant =
        moduleKey === "admin"
        && (subKey === ADMIN_RECRUITMENT_SUBMODULE_KEY || String(subKey).startsWith(`${ADMIN_RECRUITMENT_SUBMODULE_KEY}.`));
      if (!isAdminRecruitmentGrant) continue;
    }

    // --- 3-segment tab key (hr.recruitment.<tab> or admin.recruitment.<tab>) ---
    if (parts.length === 3 && parts[1] === "recruitment" && (parts[0] === "hr" || parts[0] === "admin")) {
      if (parts[0] === "hr" && hasFullHr && !restrictRecruitment) continue;
      // Admin recruitment is opt-in — always expand granted tab paths.
      const tabPath =
        parts[0] === "admin" ? ADMIN_RECRUITMENT_TAB_PATHS[subKey] : RECRUITMENT_TAB_PATHS[subKey];
      if (tabPath) paths.add(tabPath);
      continue;
    }

    // --- Parent recruitment key hr.calling-master (2-segment) ---
    if (subKey === "hr.calling-master") {
      if (hasFullHr && !restrictRecruitment) continue;
      // Imply workflow tab paths (not dropdown-master, not opt-in tabs such as referral).
      for (const tabKey of RECRUITMENT_WORKFLOW_KEYS) {
        const tabPath = RECRUITMENT_TAB_PATHS[tabKey];
        if (tabPath) paths.add(tabPath);
      }
      continue;
    }

    // --- Parent recruitment key admin.recruitment (2-segment; opt-in, never implied by full Admin) ---
    if (subKey === ADMIN_RECRUITMENT_SUBMODULE_KEY) {
      for (const tabKey of ADMIN_RECRUITMENT_WORKFLOW_KEYS) {
        const tabPath = ADMIN_RECRUITMENT_TAB_PATHS[tabKey];
        if (tabPath) paths.add(tabPath);
      }
      continue;
    }

    // Employee Administration — employee routes only (does not imply Recruitment).
    if (subKey === "admin.employee") {
      const moduleDef = NAV_MODULE_TREE.find((m) => m.value === "admin");
      const subDef = moduleDef?.subModules?.find((s) => s.value === subKey);
      if (subDef?.pathPrefix) paths.add(subDef.pathPrefix);
      continue;
    }

    // P&L module keys (pnl, pnl.fire, pnl.safety) → the P&L page only
    if (isPnlAccessKey(subKey)) {
      paths.add(PNL_APP_PATH);
      continue;
    }

    // Finance P&L site-type keys (finance.pl.fire / finance.pl.safety) → same Finance routes
    if (parts.length === 3 && parts[0] === "finance" && parts[1] === "pl") {
      paths.add("/app/accounts-finance");
      continue;
    }

    // IEV Costing page keys (fireTender.costing.<page>) → that page's routes only
    if (parts.length === 3 && parts[0] === "fireTender" && parts[1] === "costing") {
      const page = IEV_COSTING_PAGES.find((p) => p.value === subKey);
      page?.paths.forEach((p) => paths.add(p));
      continue;
    }

    // Software Support helpdesk keys → software + shared IT Support routes
    if (
      subKey === "itIs.helpdesk"
      || subKey === "itIs.helpdesk-agent"
      || subKey === "itIs.helpdesk-admin"
    ) {
      paths.add("/app/it-support");
      paths.add("/app/it-support/software");
      paths.add("/app/it-support/software/raise");
      paths.add("/app/it-support/my");
      paths.add("/app/it-support/tickets");
      if (subKey === "itIs.helpdesk-agent" || subKey === "itIs.helpdesk-admin") {
        paths.add("/app/it-support/software/queue");
      }
      if (subKey === "itIs.helpdesk-admin") {
        paths.add("/app/it-support/software/masters");
        paths.add("/app/it-support/reports");
      }
      continue;
    }

    // Hardware Support parent → all hardware pages
    if (subKey === HARDWARE_SUPPORT_PARENT_KEY) {
      HARDWARE_SUPPORT_PAGES.forEach((page) => page.paths.forEach((p) => paths.add(p)));
      paths.add("/app/it-support");
      paths.add("/app/it-support/hardware");
      paths.add("/app/it-support/my");
      continue;
    }

    // Hardware Support page keys (itIs.hardware-support.<page>)
    if (
      parts.length === 3
      && parts[0] === "itIs"
      && parts[1] === "hardware-support"
    ) {
      const page = HARDWARE_SUPPORT_PAGES.find((p) => p.value === subKey);
      page?.paths.forEach((p) => paths.add(p));
      paths.add("/app/it-support");
      if (
        subKey === HARDWARE_ACCESS_KEYS.raise
        || subKey === HARDWARE_ACCESS_KEYS.tickets
      ) {
        paths.add("/app/it-support/my");
      }
      continue;
    }

    // IEV Configuration pages picked under "Selected items" (iev-config.<slug>) for IEV sub-item / page users
    if (moduleKey === "iev-config") {
      const hasIevGrant = subMods.some((s) => String(s).startsWith("fireTender."));
      if (subKey !== "iev-config.selected" && subMods.includes("iev-config.selected") && hasIevGrant && parts[1]) {
        paths.add(`/app/fire-tender/configuration/${parts[1]}`);
      }
      continue;
    }

    if (subKey === CRM_OUTREACH_LEGACY_SUBMODULE_KEY) {
      paths.add("/app/crm-outreach");
      continue;
    }

    // --- Standard 2-segment key ---
    // Prefer the module named by the key's first segment; if the page was moved
    // (e.g. operations.fleet → top-level fleet), search the whole tree.
    const moduleDef = NAV_MODULE_TREE.find((m) => m.value === moduleKey);
    let subDef = moduleDef?.subModules?.find((s) => s.value === subKey);
    if (!subDef) {
      for (const mod of NAV_MODULE_TREE) {
        subDef = mod.subModules?.find((s) => s.value === subKey);
        if (subDef) break;
      }
    }
    if (subDef?.pathPrefix) paths.add(subDef.pathPrefix);
  }

  return paths;
}

/** Normalize jsonb / text[] / JSON-string module key lists from profiles or cache. */
export function parseAllowedModulesList(raw) {
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (raw instanceof Set) return [...raw].filter(Boolean).map(String);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Module keys where the user has sub-module access but not the full module. */
export function parseAllowedSubModules(raw) {
  return parseAllowedModulesList(raw);
}

export function getEffectiveAllowedSubModules(profile, _userMetadata = null) {
  return parseAllowedSubModules(profile?.allowed_sub_modules);
}

export function hasFullModuleAccess(accessibleModules, moduleKey) {
  return Boolean(accessibleModules?.has(moduleKey));
}

/** True when user has the full module or the specific sub-module key granted. */
export function canSeeSubModule(profile, accessibleModules, subModuleKey, userMetadata = null) {
  const moduleKey = String(subModuleKey || "").split(".")[0];
  if (!moduleKey) return false;

  // Fleet lives as top-level `fleet` but keeps the stored page key `operations.fleet`.
  if (
    (subModuleKey === FLEET_SUBMODULE_KEY || String(subModuleKey).startsWith(`${FLEET_SUBMODULE_KEY}.`)) &&
    hasFullModuleAccess(accessibleModules, FLEET_MODULE_KEY)
  ) {
    return true;
  }

  // Salary Admin: email allowlist is the only gate (not full Admin module).
  if (subModuleKey === SALARY_ADMIN_SUBMODULE_KEY) {
    return canAccessSalaryAdmin(profile, {
      email: userMetadata?.email || profile?.email,
    });
  }

  // Compliance: allowlisted emails, Super Admin / full module, or User Management grant.
  if (String(subModuleKey || "").startsWith("compliance.")) {
    const sectionKey = resolveComplianceSectionKey(subModuleKey) || subModuleKey;
    if (
      canAccessComplianceSection(profile, {
        email: userMetadata?.email || profile?.email,
      }, sectionKey)
    ) {
      return true;
    }
    if (hasFullModuleAccess(accessibleModules, "compliance")) return true;
    const granted = getEffectiveAllowedSubModules(profile, userMetadata);
    return (
      granted.includes(sectionKey) ||
      granted.includes(subModuleKey) ||
      granted.some((k) => String(k).startsWith(`${sectionKey}.`))
    );
  }

  if (
    subModuleKey !== RULES_CONSOLE_SUBMODULE_KEY
    && subModuleKey !== FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY
    && subModuleKey !== PETTY_CASH_SUBMODULE_KEY
    && !String(subModuleKey || "").startsWith(`${PETTY_CASH_SUBMODULE_KEY}.`)
    && subModuleKey !== ADMIN_RECRUITMENT_SUBMODULE_KEY
    && !String(subModuleKey || "").startsWith(`${ADMIN_RECRUITMENT_SUBMODULE_KEY}.`)
    && subModuleKey !== CONFERENCE_ROOMS_ADMIN_KEY
    && hasFullModuleAccess(accessibleModules, moduleKey)
  ) {
    return true;
  }
  const role = normalizeAppRole(profile?.role);
  if (
    subModuleKey === FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY
    && (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO)
  ) {
    return true;
  }
  const granted = getEffectiveAllowedSubModules(profile, userMetadata);
  // Employee Administration already includes Employee Master.
  if (subModuleKey === EMPLOYEE_MASTER_SUBMODULE_KEY && granted.includes("admin.employee")) return true;
  return granted.includes(subModuleKey);
}

export function getPartialAccessModuleKeys(profile, userMetadata = null) {
  const full = new Set([
    resolveTeamModuleKey(profile?.team),
    ...normalizedAllowedModuleKeys(profile),
  ].filter(Boolean));
  if (hasHrSectionScope(profile, userMetadata)) full.delete("hr");
  if (hasAdminSectionScope(profile, userMetadata)) full.delete("admin");
  const partial = new Set();
  for (const subKey of getEffectiveAllowedSubModules(profile, userMetadata)) {
    const mod = String(subKey).split(".")[0];
    if (mod && !full.has(mod) && isRoutableModuleKey(mod)) partial.add(mod);
    // P&L keys live under Finance in the sidebar.
    if (isPnlAccessKey(subKey) && !full.has("finance") && isRoutableModuleKey("finance")) partial.add("finance");
    // Fleet page key is still `operations.fleet` — also expose top-level `fleet` in the sidebar.
    if (
      (subKey === FLEET_SUBMODULE_KEY || String(subKey).startsWith(`${FLEET_SUBMODULE_KEY}.`)) &&
      !full.has(FLEET_MODULE_KEY) &&
      isRoutableModuleKey(FLEET_MODULE_KEY)
    ) {
      partial.add(FLEET_MODULE_KEY);
    }
  }
  return partial;
}

/** Sidebar visibility: full module access + parents of granted sub-modules. */
export function getNavVisibleModuleKeys(profile, accessibleModules, userMetadata = null) {
  const visible = new Set(accessibleModules || []);
  getPartialAccessModuleKeys(profile, userMetadata).forEach((k) => visible.add(k));
  // Marketing and crmOutreach grants both expose this module in the sidebar.
  if (visible.has("marketing")) visible.add("crmOutreach");
  return visible;
}

/** Corporate HR/Admin → Probation Reviews (list + /:id). Access is decided by probationAccess.js. */
export const PROBATION_REVIEWS_APP_PATH = "/app/admin/probation-reviews";
/** Opt-in page key in User Management (never implied by full Admin). */
export const PROBATION_REVIEWS_SUBMODULE_KEY = "admin.probation-reviews";
/**
 * Opt-in View All: see every probation review, edit/remarks/signature, audit history.
 * Never implied by Admin module, the Probation Reviews page key, or any role.
 * Database mirror: public.current_user_has_probation_view_all().
 */
export const PROBATION_VIEW_ALL_KEY = "admin.probation-reviews.view-all";

export function isProbationReviewsAppPath(pathname) {
  const p = normalizeAppPath(pathname);
  return p === PROBATION_REVIEWS_APP_PATH || p.startsWith(`${PROBATION_REVIEWS_APP_PATH}/`);
}

/** True when profiles.allowed_sub_modules includes View All Probation Reviews. */
export function hasProbationViewAll(profile) {
  return parseAllowedSubModules(profile?.allowed_sub_modules).includes(PROBATION_VIEW_ALL_KEY);
}

/** Rules Console: granted only by its own key — a full Admin module does not imply it. */
export const RULES_CONSOLE_SUBMODULE_KEY = "admin.rules-console";

/** Admin In-house Recruitment: opt-in only — a full Admin module does not imply it. */
export const ADMIN_RECRUITMENT_SUBMODULE_KEY = "admin.recruitment";
/** Admin → Petty Cash (Dashboard, Overhead & Vendor Master, Daily Expense Entry). Explicit-only grant. */
export const PETTY_CASH_SUBMODULE_KEY = "admin.petty-cash";
/** Opt-in: add / edit / delete overhead categories and vendors (implies Petty Cash). */
export const PETTY_CASH_MANAGE_MASTERS_KEY = "admin.petty-cash.manage-masters";
export const PETTY_CASH_APP_PATH = "/app/admin/petty-cash";

/** admin.petty-cash or any admin.petty-cash.* permission key. */
export function isPettyCashKey(key) {
  const k = String(key || "");
  return k === PETTY_CASH_SUBMODULE_KEY || k.startsWith(`${PETTY_CASH_SUBMODULE_KEY}.`);
}

/**
 * Projects → Task Allotment. Its own page key, so it can be granted without Project Dashboard.
 * Existing `projects.dashboard` grants keep opening it (the dashboard prefix covers its route),
 * so no stored permission changes. Database mirror: projects.task_allotment_base_access_for().
 */
export const TASK_ALLOTMENT_SUBMODULE_KEY = "projects.task-allotment";
export const TASK_ALLOTMENT_APP_PATH = "/app/projects/dashboard/task-allotment";
/**
 * Opt-in Master Access: manage the Employee Workload Master. Never implied by page access,
 * the Projects module or any role; works together with Task Allotment page access.
 * Database mirror: projects.task_allotment_can_manage_master().
 */
export const TASK_ALLOTMENT_MASTER_KEY = "projects.task-allotment.master";

/**
 * Navigation pages that an older page key also opens, so grants made before the page had its
 * own key keep working. Read by canSeeNavPath; never changes stored permissions.
 */
export const NAV_PAGE_ALSO_OPENED_BY = Object.freeze({
  [TASK_ALLOTMENT_SUBMODULE_KEY]: Object.freeze(["projects.dashboard"]),
});

/** Internal Utilities → Conference Rooms. */
export const CONFERENCE_ROOMS_MODULE_KEY = "conferenceRooms";
export const CONFERENCE_ROOMS_SUBMODULE_KEY = "conferenceRooms.booking";
/** Opt-in: manage rooms and all bookings (mirrors SQL current_user_can_manage_conference_rooms). */
export const CONFERENCE_ROOMS_ADMIN_KEY = "conferenceRooms.admin";
export const CONFERENCE_ROOMS_APP_PATH = "/app/conference-rooms";
export const CONFERENCE_ROOMS_LEGACY_APP_PATH = "/app/admin/conference-rooms";

/**
 * Fleet Management — top-level module in User Management / access checks.
 * Sub-module key remains `operations.fleet` so existing profile grants stay valid.
 */
export const FLEET_MODULE_KEY = "fleet";
export const FLEET_SUBMODULE_KEY = "operations.fleet";
export const FLEET_APP_PATH = "/app/fire-tender-vehicle-management";

export function isFleetAccessKey(key) {
  const k = String(key || "");
  return (
    k === FLEET_MODULE_KEY ||
    k === FLEET_SUBMODULE_KEY ||
    k.startsWith(`${FLEET_SUBMODULE_KEY}.`) ||
    k.startsWith(`${FLEET_MODULE_KEY}.`)
  );
}

export function isConferenceRoomsKey(key) {
  const k = String(key || "");
  return k === CONFERENCE_ROOMS_SUBMODULE_KEY || k.startsWith("conferenceRooms.");
}

/** Finance → Master PO At Glance: opt-in page (Super Admins always; otherwise User Management tick only). */
export const FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY = "finance.po-at-glance";
export const FINANCE_MASTER_PO_AT_GLANCE_PATH = "/app/accounts-finance/po-at-glance";
/**
 * P&L module (finance.pnl_* backend). Its own page key `pnl` plus opt-in site-type scopes
 * `pnl.fire` / `pnl.safety` — independent of Finance and of Site Ledger's finance.pl keys.
 * The database decides what each user sees (finance.pnl_has_module_access); these keys only open the page.
 */
export const PNL_SUBMODULE_KEY = "pnl";
export const PNL_SCOPE_KEYS = ["pnl.fire", "pnl.safety"];
export const PNL_APP_PATH = "/app/accounts-finance/pl-redesign";
export const isPnlAccessKey = (key) => key === PNL_SUBMODULE_KEY || String(key || "").startsWith(`${PNL_SUBMODULE_KEY}.`);

export const CRM_OUTREACH_CLIENT_SUBMODULE_KEY = "crmOutreach.client";
export const CRM_OUTREACH_INHOUSE_SUBMODULE_KEY = "crmOutreach.inhouse";
/** Older single grant — still means both audiences. */
const CRM_OUTREACH_LEGACY_SUBMODULE_KEY = "crmOutreach.home";

/**
 * Which Mail Outreach audiences the user may open.
 * Full module (crmOutreach / marketing), Admin roles or the legacy key → both.
 * Otherwise only the granted crmOutreach.client / crmOutreach.inhouse sub-modules.
 */
export function getCrmOutreachAudienceAccess(profile, accessibleModules, userMetadata = null) {
  const role = normalizeAppRole(profile?.role);
  const full =
    accessibleModules?.has("crmOutreach") ||
    accessibleModules?.has("marketing") ||
    role === ROLES.SUPER_ADMIN ||
    role === ROLES.SUPER_ADMIN_PRO ||
    role === ROLES.ADMIN;
  const subs = getEffectiveAllowedSubModules(profile, userMetadata);
  if (full || subs.includes(CRM_OUTREACH_LEGACY_SUBMODULE_KEY)) return { client: true, inhouse: true };
  return {
    client: subs.includes(CRM_OUTREACH_CLIENT_SUBMODULE_KEY),
    inhouse: subs.includes(CRM_OUTREACH_INHOUSE_SUBMODULE_KEY),
  };
}

export const TEAMS = [
  { value: "hr", label: "HR" },
  { value: "compliance", label: "Compliance" },
  { value: "admin", label: "Admin" },
  { value: "sales", label: "Sales" },
  { value: "marketing", label: "Marketing" },
  { value: "maintenance", label: "Maintenance" },
  { value: "commercial", label: "Commercial" },
  { value: "billing", label: "Billing" },
  { value: "tracking", label: "Tracking" },
  { value: "operations", label: "Site Operations" },
  { value: "fleet", label: "Fleet Management" },
  { value: "production", label: "Production " },
  { value: "projects", label: "Projects" },
  { value: "procurement", label: "Procurement" },
  { value: "amc", label: "AMC" },
  { value: "finance", label: "Finance/Accounts" },
  { value: "fireTender", label: "IEV" },
  { value: "indusLms", label: "Indus LMS / Trainings" },
  { value: "itIs", label: "IT/IS" },
];

/**
 * NAV_MODULE_TREE — single source of truth for modules and their sub-modules.
 * Kept in sync with the sidebar in Layout.jsx.
 * Each entry has:
 *   value       — module key used in allowed_modules / getAccessibleModules
 *   label       — display label
 *   subModules  — optional sub-modules; each has value (globally unique: "module.key") and label
 *
 * Sub-module `value` format: "<moduleKey>.<subKey>" (e.g. "hr.attendance").
 * When a sub-module key is present in `allowed_sub_modules`, and the full module is NOT in
 * `allowed_modules`, only routes matching that sub-module's path prefix are accessible.
 *
 * Tab-level keys use a 3-segment format: "<moduleKey>.<subModuleKey>.<tabKey>".
 * Example: "hr.recruitment.candidates" → /app/hr/calling-master/candidates
 *          "admin.recruitment.candidates" → /app/admin/recruitment/candidates
 * A 3-segment key is stored in allowed_sub_modules exactly like 2-segment ones.
 * The parent 2-segment key (hr.calling-master / admin.recruitment) implies workflow tab children
 * (not admin-only or opt-in tabs such as *.recruitment.referral).
 */

/**
 * Shared Calling Database tabs. "dropdown-master" is adminOnly (Admin+ role).
 * "referral" is optIn — parent keys never imply it.
 */
const RECRUITMENT_TAB_DEFS = [
  { suffix: "dashboard",        label: "Dashboard",        tabTo: ".",                 end: true  },
  { suffix: "requisitions",      label: "Requisitions",     tabTo: "requisitions",      adminScopeOnly: true },
  { suffix: "candidates",        label: "Candidates",       tabTo: "candidates"                   },
  { suffix: "referral",          label: "Add Referral",     tabTo: "referral",          optIn: true },
  { suffix: "offer-generation",  label: "Offer Generation", tabTo: "offer-generation"             },
  { suffix: "offer-response",    label: "Offer Response",   tabTo: "offer-response"               },
  { suffix: "joining",           label: "Joining",          tabTo: "joining"                      },
  { suffix: "iom",               label: "IOM",              tabTo: "iom"                          },
  { suffix: "conversion",        label: "Conversion",       tabTo: "conversion"                   },
  { suffix: "dropdown-master",   label: "Dropdown Master",  tabTo: "dropdown-master",  adminOnly: true },
];

/**
 * Admin in-house recruitment sections. `legacy` lists tab suffixes from the retired Admin
 * workflow so access already granted under those keys keeps opening the equivalent section.
 */
const ADMIN_RECRUITMENT_TAB_DEFS = [
  { suffix: "dashboard",     label: "Dashboard",           tabTo: ".",             end: true },
  { suffix: "requisitions",  label: "Requisitions",        tabTo: "requisitions"             },
  { suffix: "candidates",    label: "Candidates",          tabTo: "candidates",    legacy: ["referral"] },
  { suffix: "interviews",    label: "Interviews",          tabTo: "interviews"               },
  { suffix: "offers",        label: "Offers",              tabTo: "offers",        legacy: ["offer-generation", "offer-response"] },
  { suffix: "documents",     label: "Documents",           tabTo: "documents"                },
  { suffix: "joining",       label: "Joining",             tabTo: "joining",       legacy: ["iom"] },
  { suffix: "conversion",    label: "Employee Conversion", tabTo: "conversion"               },
  { suffix: "communication", label: "Communication",       tabTo: "communication"            },
  { suffix: "reports",       label: "Reports",             tabTo: "reports"                  },
  { suffix: "settings",      label: "Settings",            tabTo: "settings",      legacy: ["dropdown-master"] },
];

function buildRecruitmentFamily({ moduleKey, parentKey, tabPrefix, indexPath, defs = RECRUITMENT_TAB_DEFS }) {
  const tabs = defs.map((t) => ({
    value: `${tabPrefix}.${t.suffix}`,
    label: t.label,
    tabTo: t.tabTo,
    ...(t.end ? { end: true } : {}),
    ...(t.optIn ? { optIn: true } : {}),
    ...(t.adminOnly ? { adminOnly: true } : {}),
    ...(t.adminScopeOnly ? { adminScopeOnly: true } : {}),
    ...(t.legacy?.length ? { legacyKeys: t.legacy.map((s) => `${tabPrefix}.${s}`) } : {}),
  }));
  const tabPath = (t) => (t.tabTo === "." ? indexPath : `${indexPath}/${t.tabTo}`);
  const paths = Object.fromEntries(
    tabs.flatMap((t) => [[t.value, tabPath(t)], ...(t.legacyKeys || []).map((k) => [k, tabPath(t)])])
  );
  return {
    moduleKey,
    parentKey,
    tabPrefix,
    indexPath,
    tabs,
    paths,
    workflowKeys: tabs
      .filter((t) => {
        if (t.adminOnly || t.optIn) return false;
        if (t.adminScopeOnly && moduleKey !== "admin") return false;
        return true;
      })
      .map((t) => t.value),
    allTabKeys: tabs.flatMap((t) => [t.value, ...(t.legacyKeys || [])]),
  };
}

export const HR_RECRUITMENT_FAMILY = buildRecruitmentFamily({
  moduleKey: "hr",
  parentKey: "hr.calling-master",
  tabPrefix: "hr.recruitment",
  indexPath: "/app/hr/calling-master",
});

export const ADMIN_RECRUITMENT_FAMILY = buildRecruitmentFamily({
  moduleKey: "admin",
  parentKey: "admin.recruitment",
  tabPrefix: "admin.recruitment",
  indexPath: "/app/admin/recruitment",
  defs: ADMIN_RECRUITMENT_TAB_DEFS,
});

/** Canonical HR Calling Database tab keys (User Management + HR layout). */
export const RECRUITMENT_TAB_KEYS = HR_RECRUITMENT_FAMILY.tabs;

/** All workflow tab keys (non-admin, non-opt-in). Granted when the parent hr.calling-master is set. */
export const RECRUITMENT_WORKFLOW_KEYS = HR_RECRUITMENT_FAMILY.workflowKeys;

export const ADMIN_RECRUITMENT_TAB_KEYS = ADMIN_RECRUITMENT_FAMILY.tabs;
export const ADMIN_RECRUITMENT_WORKFLOW_KEYS = ADMIN_RECRUITMENT_FAMILY.workflowKeys;
export const ALL_ADMIN_RECRUITMENT_TAB_KEYS = ADMIN_RECRUITMENT_FAMILY.allTabKeys;

function recruitmentFamilyForScope(scope) {
  return scope === "admin" ? ADMIN_RECRUITMENT_FAMILY : HR_RECRUITMENT_FAMILY;
}

export function isRecruitmentOptInTabKey(value) {
  return RECRUITMENT_TAB_DEFS.some((t) => t.optIn && (
    value === `hr.recruitment.${t.suffix}` || value === `admin.recruitment.${t.suffix}`
  ));
}

/**
 * Toggle a recruitment parent or tab key in allowed_sub_modules (HR or Admin).
 * Opt-in tabs are independent of the parent (checking parent does not add/remove them).
 * Returns null when subValue is not a recruitment access key.
 */
export function toggleRecruitmentAccessKey(currentSubModules, subValue) {
  const list = Array.isArray(currentSubModules) ? [...currentSubModules] : [];
  const family = [HR_RECRUITMENT_FAMILY, ADMIN_RECRUITMENT_FAMILY].find(
    (f) => f.parentKey === subValue || f.allTabKeys.includes(subValue)
  );
  if (!family) return null;

  const has = list.includes(subValue);

  if (subValue === family.parentKey) {
    if (!has) {
      const kept = list.filter(
        (s) => s !== family.parentKey && !family.workflowKeys.includes(s)
      );
      return [...kept, family.parentKey, ...family.workflowKeys];
    }
    return list.filter(
      (s) => s !== family.parentKey && !family.workflowKeys.includes(s)
    );
  }

  if (isRecruitmentOptInTabKey(subValue)) {
    return has ? list.filter((s) => s !== subValue) : [...list, subValue];
  }

  if (!has) {
    const withoutParent = list.filter((s) => s !== family.parentKey);
    return [...withoutParent, subValue];
  }
  return list.filter((s) => s !== subValue);
}

/** All HR tab keys including the admin-only one. */
export const ALL_RECRUITMENT_TAB_KEYS = HR_RECRUITMENT_FAMILY.allTabKeys;

/**
 * Path prefix for each HR recruitment tab key.
 * The dashboard tab maps to the index route /app/hr/calling-master (no trailing segment).
 * All other tabs map to /app/hr/calling-master/<segment>.
 */
const RECRUITMENT_TAB_PATHS = HR_RECRUITMENT_FAMILY.paths;
const ADMIN_RECRUITMENT_TAB_PATHS = ADMIN_RECRUITMENT_FAMILY.paths;

export const RECRUITMENT_INDEX_PATH = HR_RECRUITMENT_FAMILY.indexPath;
export const ADMIN_RECRUITMENT_INDEX_PATH = ADMIN_RECRUITMENT_FAMILY.indexPath;

/** Normalize /app paths for stable comparisons (no trailing slash). */
export function normalizeAppPath(pathname) {
  if (!pathname) return "";
  const trimmed = String(pathname).replace(/\/$/, "");
  return trimmed || "/";
}

export function isRecruitmentIndexPath(pathname) {
  return normalizeAppPath(pathname) === RECRUITMENT_INDEX_PATH;
}

export function isAdminRecruitmentIndexPath(pathname) {
  return normalizeAppPath(pathname) === ADMIN_RECRUITMENT_INDEX_PATH;
}

export function getRecruitmentScopeFromPath(pathname) {
  return isCallingMasterPath(pathname, ADMIN_RECRUITMENT_INDEX_PATH) ? "admin" : "hr";
}

/** Keys in allowed_sub_modules that scope Calling Database tab access. */
export function getRecruitmentRestrictionKeys(profile, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  const subMods = getEffectiveAllowedSubModules(profile, userMetadata);
  return subMods.filter(
    (k) =>
      k === family.parentKey ||
      (String(k).startsWith(`${family.tabPrefix}.`) && family.allTabKeys.includes(k))
  );
}

export function hasRecruitmentTabRestrictions(profile, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  return getRecruitmentRestrictionKeys(profile, userMetadata, scope).some(
    (k) => k === family.parentKey || !isRecruitmentOptInTabKey(k)
  );
}

/** HR sections and Recruitment pages ticked in User Management. Opt-in extras (Add Referral) do not limit HR. */
function isHrSectionScopeKey(key) {
  const k = String(key || "");
  if (!k.startsWith("hr.") || isRecruitmentOptInTabKey(k)) return false;
  const hrSections = NAV_MODULE_TREE.find((m) => m.value === "hr")?.subModules || [];
  return hrSections.some((s) => s.value === k) || ALL_RECRUITMENT_TAB_KEYS.includes(k);
}

/**
 * HR-team user with HR sections ticked → only those sections.
 * Nothing ticked, or HR ticked as a full module → the whole HR module.
 */
export function hasHrSectionScope(profile, userMetadata = null) {
  if (resolveTeamModuleKey(profile?.team) !== "hr") return false;
  if (normalizedAllowedModuleKeys(profile).includes("hr")) return false;
  return getEffectiveAllowedSubModules(profile, userMetadata).some(isHrSectionScopeKey);
}

/** Admin sections ticked in User Management (e.g. Employee Master only). Opt-in extras do not limit Admin. */
function isAdminSectionScopeKey(key) {
  const k = String(key || "");
  if (!k.startsWith("admin.") || k === RULES_CONSOLE_SUBMODULE_KEY) return false;
  // Recruitment is opt-in; ticking it alone must not shrink the rest of Admin for Admin-team users.
  if (k === ADMIN_RECRUITMENT_SUBMODULE_KEY || k.startsWith(`${ADMIN_RECRUITMENT_SUBMODULE_KEY}.`)) return false;
  const adminSections = NAV_MODULE_TREE.find((m) => m.value === "admin")?.subModules || [];
  return adminSections.some((s) => s.value === k && !s.optIn);
}

/**
 * Admin-team user with Admin sections ticked → only those sections.
 * Nothing ticked, or Admin ticked as a full module → the whole Admin module.
 */
export function hasAdminSectionScope(profile, userMetadata = null) {
  if (resolveTeamModuleKey(profile?.team) !== "admin") return false;
  if (normalizedAllowedModuleKeys(profile).includes("admin")) return false;
  return getEffectiveAllowedSubModules(profile, userMetadata).some(isAdminSectionScopeKey);
}

/** First ticked HR section, in menu order. */
function firstHrSectionPath(profile, accessibleModules) {
  const subs = getEffectiveAllowedSubModules(profile);
  const hrSections = NAV_MODULE_TREE.find((m) => m.value === "hr")?.subModules || [];
  for (const sub of hrSections) {
    if (sub.value === HR_RECRUITMENT_FAMILY.parentKey) {
      if (hasAnyRecruitmentTabAccess(profile, accessibleModules)) {
        return getRecruitmentLandingPath(profile, accessibleModules);
      }
      continue;
    }
    if (subs.includes(sub.value)) return sub.pathPrefix;
  }
  return null;
}

/** First ticked Admin section, in menu order. */
function firstAdminSectionPath(profile, accessibleModules) {
  const subs = getEffectiveAllowedSubModules(profile);
  const adminSections = NAV_MODULE_TREE.find((m) => m.value === "admin")?.subModules || [];
  for (const sub of adminSections) {
    if (sub.value === "admin.recruitment") {
      if (hasAnyRecruitmentTabAccess(profile, accessibleModules, null, "admin")) {
        return getRecruitmentLandingPath(profile, accessibleModules, null, "admin");
      }
      continue;
    }
    if (subs.includes(sub.value)) return sub.pathPrefix;
  }
  return null;
}

function recruitmentPathMatches(pathname, prefixPath, indexPath = RECRUITMENT_INDEX_PATH) {
  const normalizedPath = normalizeAppPath(pathname);
  const normalizedPrefix = normalizeAppPath(prefixPath);
  if (normalizedPrefix === indexPath) {
    return normalizedPath === normalizedPrefix;
  }
  if (normalizedPath === normalizedPrefix) return true;
  return normalizedPath.startsWith(`${normalizedPrefix}/`);
}

function subModulePathsIncludeRecruitment(subModulePaths, indexPath = RECRUITMENT_INDEX_PATH) {
  if (!subModulePaths?.size) return false;
  return [...subModulePaths].some(
    (p) => p === indexPath || p.startsWith(`${indexPath}/`)
  );
}

function isCallingMasterPath(pathname, indexPath = RECRUITMENT_INDEX_PATH) {
  const normalized = normalizeAppPath(pathname);
  return (
    normalized === indexPath ||
    normalized.startsWith(`${indexPath}/`)
  );
}

/**
 * Tab visibility for Calling Database — shared by layout, index redirect, and sidebar landing.
 * Dropdown Master is Admin+ only regardless of per-user grants.
 * Users with recruitment keys in allowed_sub_modules are restricted to those tabs.
 */
export function canSeeRecruitmentTab(tabDef, profile, accessibleModules, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  const role = normalizeAppRole(profile?.role);
  if (tabDef?.adminScopeOnly && scope !== "admin") return false;
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return true;

  if (tabDef?.adminOnly) {
    return role === ROLES.ADMIN;
  }

  const subMods = getEffectiveAllowedSubModules(profile, userMetadata);
  const restricted = hasRecruitmentTabRestrictions(profile, userMetadata, scope);

  // Admin In-house Recruitment is opt-in only — never implied by full Admin module.
  if (scope === "admin") {
    if (tabDef?.optIn) return subMods.includes(tabDef.value);
    if (subMods.includes(family.parentKey)) return true;
    return subMods.includes(tabDef?.value) || (tabDef?.legacyKeys || []).some((k) => subMods.includes(k));
  }

  if (tabDef?.optIn) {
    if (accessibleModules?.has(family.moduleKey) && !restricted) return true;
    return subMods.includes(tabDef.value);
  }

  if (accessibleModules?.has(family.moduleKey) && !restricted) return true;

  if (subMods.includes(family.parentKey)) return true;
  return subMods.includes(tabDef?.value) || (tabDef?.legacyKeys || []).some((k) => subMods.includes(k));
}

export function getVisibleRecruitmentTabs(profile, accessibleModules, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  return family.tabs.filter((tab) =>
    canSeeRecruitmentTab(tab, profile, accessibleModules, userMetadata, scope)
  );
}

export function hasRecruitmentDashboardAccess(profile, accessibleModules, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  const dashboard = family.tabs.find((t) => t.tabTo === ".");
  return canSeeRecruitmentTab(dashboard, profile, accessibleModules, userMetadata, scope);
}

/** First allowed tab route — used for sidebar link and index redirect when Dashboard is not granted. */
export function getRecruitmentLandingPath(profile, accessibleModules, userMetadata = null, scope = "hr") {
  const family = recruitmentFamilyForScope(scope);
  const visible = getVisibleRecruitmentTabs(profile, accessibleModules, userMetadata, scope);
  if (!visible.length) return family.indexPath;
  const first = visible[0];
  if (first.tabTo === ".") return family.indexPath;
  return `${family.indexPath}/${first.tabTo}`;
}

export function hasAnyRecruitmentTabAccess(profile, accessibleModules, userMetadata = null, scope = "hr") {
  return getVisibleRecruitmentTabs(profile, accessibleModules, userMetadata, scope).length > 0;
}

/**
 * IEV Costing pages (User Management level 3 under "IEV Costing").
 * `paths` are the routes each page needs, including its detail pages.
 */
/** Opt-in beside Costing Sheet: view NET TOTAL section and its values. */
export const IEV_COSTING_NET_TOTAL_KEY = "fireTender.costing.costing-sheet.net-total";
export const IEV_COSTING_SHEET_KEY = "fireTender.costing.costing-sheet";

export const IEV_COSTING_PAGES = [
  { value: "fireTender.costing.tender", tab: "tender", label: "New Tender", paths: ["/app/fire-tender/costing-hub/tender"] },
  {
    value: IEV_COSTING_SHEET_KEY,
    tab: "costing",
    label: "Costing Sheet",
    paths: ["/app/fire-tender/costing-hub/costing", "/app/fire-tender/costing"],
    extras: [
      {
        value: IEV_COSTING_NET_TOTAL_KEY,
        label: "Net Total Access",
        hint: "View the NET TOTAL section and its values on the Costing Sheet.",
      },
    ],
  },
  {
    value: "fireTender.costing.quotation",
    tab: "quotation",
    label: "Quotation",
    paths: ["/app/fire-tender/costing-hub/quotation", "/app/fire-tender/quotation"],
  },
  { value: "fireTender.costing.po-at-glance", tab: "oc", label: "PO At Glance", paths: ["/app/fire-tender/costing-hub/oc"] },
];

/**
 * Whether the user may see the Costing Sheet NET TOTAL section.
 * Super Admin / Super Admin Pro → always (unchanged).
 * Everyone else → only when User Management has Net Total Access ticked
 * (`fireTender.costing.costing-sheet.net-total`). Full IEV / team / Costing Sheet
 * alone must not keep Net Total visible after that tick is revoked.
 */
export function canViewIevCostingNetTotal(profile, _accessibleModules) {
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return true;
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  return subs.includes(IEV_COSTING_NET_TOTAL_KEY);
}

/**
 * IEV Costing tab ids ("tender" | "costing" | "quotation" | "oc") the user may open.
 * Full IEV module, IEV Costing or IEV Dashboard sub-item, or no page keys at all → every tab (unchanged behaviour).
 * Otherwise only the ticked pages.
 */
export function getAllowedIevCostingTabs(profile, accessibleModules) {
  const all = IEV_COSTING_PAGES.map((page) => page.tab);
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return all;
  if (accessibleModules?.has?.("fireTender")) return all;
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  if (subs.includes("fireTender.costing") || subs.includes("fireTender.dashboard")) return all;
  const picked = IEV_COSTING_PAGES.filter((page) => subs.includes(page.value)).map((page) => page.tab);
  return picked.length ? picked : all;
}

/**
 * Projects — Enquiry Master pages (User Management level 3 under "Enquiry Master").
 * `paths` are the routes each page needs.
 */
export const PROJECTS_ENQUIRY_PAGES = [
  { value: "projects.enquiry.dashboard", tab: "enquiry-dashboard", label: "Dashboard", paths: ["/app/projects/enquiry/enquiry-dashboard"] },
  {
    value: "projects.enquiry.database",
    tab: "enquiry-database",
    label: "Enquiry Database",
    paths: ["/app/projects/enquiry/enquiry-database", "/app/projects/enquiry/enquiry-entry"],
  },
  {
    value: "projects.enquiry.kpi",
    tab: "enquiry-kpi",
    label: "KPI",
    paths: ["/app/projects/enquiry/enquiry-kpi"],
    // Opt-in: Super Admins, or users ticked for KPI in User Management (not implied by Enquiry Master or Projects).
    optIn: true,
  },
  { value: "projects.enquiry.dropdown", tab: "enquiry-dropdown", label: "Enquiry Dropdown", paths: ["/app/projects/enquiry/enquiry-dropdown"] },
];

export const PROJECTS_ENQUIRY_KPI_PATH = "/app/projects/enquiry/enquiry-kpi";

/**
 * Enquiry Master access level (User Management → "Enquiry Master access").
 * Stored in allowed_sub_modules; they are not pages and open no routes.
 *   - View only (View ticked, Edit not): open and read enquiry records; no create / edit / delete /
 *     import / dropdown changes. L1 managers keep Approve / Reject.
 *   - Edit ticked, or neither ticked: existing behaviour (unchanged for current users).
 * Enforced in the database by migration 20261118182000 (projects.current_user_enquiry_view_only).
 */
export const PROJECTS_ENQUIRY_VIEW_KEY = "projects.enquiry.view";
export const PROJECTS_ENQUIRY_EDIT_KEY = "projects.enquiry.edit";
export const PROJECTS_ENQUIRY_ACCESS_LEVELS = [
  { value: PROJECTS_ENQUIRY_VIEW_KEY, label: "View", hint: "Open and read enquiry records only." },
  { value: PROJECTS_ENQUIRY_EDIT_KEY, label: "Edit", hint: "Create, update and delete as today (includes View)." },
];

/** True when the user may only view Enquiry Master records. Super Admins are never restricted. */
export function isProjectsEnquiryViewOnly(profile) {
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return false;
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  return subs.includes(PROJECTS_ENQUIRY_VIEW_KEY) && !subs.includes(PROJECTS_ENQUIRY_EDIT_KEY);
}

/**
 * Toggle an Enquiry Master access-level key. Edit implies View; removing View removes Edit.
 * @returns {string[]} new allowed_sub_modules
 */
export function toggleProjectsEnquiryAccessLevel(currentSubModules, key) {
  const list = Array.isArray(currentSubModules) ? [...currentSubModules] : [];
  const has = list.includes(key);
  const without = (keys) => list.filter((k) => !keys.includes(k));
  if (key === PROJECTS_ENQUIRY_EDIT_KEY) {
    return has ? without([PROJECTS_ENQUIRY_EDIT_KEY]) : [...without([PROJECTS_ENQUIRY_VIEW_KEY, PROJECTS_ENQUIRY_EDIT_KEY]), PROJECTS_ENQUIRY_VIEW_KEY, PROJECTS_ENQUIRY_EDIT_KEY];
  }
  if (key === PROJECTS_ENQUIRY_VIEW_KEY) {
    return has ? without([PROJECTS_ENQUIRY_VIEW_KEY, PROJECTS_ENQUIRY_EDIT_KEY]) : [...list, PROJECTS_ENQUIRY_VIEW_KEY];
  }
  return list;
}

/**
 * Enquiry Master tab ids the user may open.
 * Full Projects module, Enquiry Master sub-item, or no page keys at all → every standard tab (unchanged behaviour).
 * Otherwise only the ticked pages. Opt-in pages (KPI) need their own tick in every case.
 */
export function getAllowedProjectsEnquiryTabs(profile, accessibleModules) {
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  const optIn = PROJECTS_ENQUIRY_PAGES.filter((page) => page.optIn && subs.includes(page.value));
  const standard = PROJECTS_ENQUIRY_PAGES.filter((page) => !page.optIn);
  const allowed = (pages) => {
    const set = new Set([...pages, ...optIn].map((page) => page.value));
    return PROJECTS_ENQUIRY_PAGES.filter((page) => set.has(page.value)).map((page) => page.tab);
  };
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return allowed(PROJECTS_ENQUIRY_PAGES);
  if (accessibleModules?.has?.("projects")) return allowed(standard);
  if (subs.includes("projects.enquiry")) return allowed(standard);
  const picked = standard.filter((page) => subs.includes(page.value));
  return allowed(picked.length || optIn.length ? picked : standard);
}

/** Enquiry Master tabs the user may open and whose route the route guard also allows. */
export function getOpenableProjectsEnquiryTabs(profile, accessibleModules, subModulePaths) {
  return getAllowedProjectsEnquiryTabs(profile, accessibleModules).filter((tab) =>
    isPathAllowed(`/app/projects/enquiry/${tab}`, accessibleModules || new Set(), subModulePaths)
  );
}

/**
 * Maintenance — Enquiry Master (Projects-style enquiry register tables; UI renamed from Enquiry Register).
 * One page grant (maintenance.enquiry-master) opens every tab; KPI is shown to managers and above.
 * View / Edit access levels are enforced by maintenance.enquiry_register_view_only()
 * (migrations 20261207120000 + 20261207160000). Legacy enquiry-register.* keys still count as view-only.
 */
export const MAINTENANCE_ENQUIRY_MASTER_PATH = "/app/maintenance/enquiry-master";
/** @deprecated Use MAINTENANCE_ENQUIRY_MASTER_PATH */
export const MAINTENANCE_ENQUIRY_REGISTER_PATH = MAINTENANCE_ENQUIRY_MASTER_PATH;
export const MAINTENANCE_ENQUIRY_TABS = ["enquiry-dashboard", "enquiry-database", "enquiry-kpi", "enquiry-dropdown"];
export const MAINTENANCE_ENQUIRY_VIEW_KEY = "maintenance.enquiry-master.view";
export const MAINTENANCE_ENQUIRY_EDIT_KEY = "maintenance.enquiry-master.edit";
const MAINTENANCE_ENQUIRY_LEGACY_VIEW_KEY = "maintenance.enquiry-register.view";
const MAINTENANCE_ENQUIRY_LEGACY_EDIT_KEY = "maintenance.enquiry-register.edit";
export const MAINTENANCE_ENQUIRY_ACCESS_LEVELS = [
  { value: MAINTENANCE_ENQUIRY_VIEW_KEY, label: "View", hint: "Open and read Maintenance enquiry records only." },
  { value: MAINTENANCE_ENQUIRY_EDIT_KEY, label: "Edit", hint: "Create, update and delete Maintenance enquiries (includes View)." },
];

/** True when the user may only view Maintenance Enquiry Master records. Super Admins are never restricted. */
export function isMaintenanceEnquiryViewOnly(profile) {
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return false;
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  const hasEdit =
    subs.includes(MAINTENANCE_ENQUIRY_EDIT_KEY) || subs.includes(MAINTENANCE_ENQUIRY_LEGACY_EDIT_KEY);
  const hasView =
    subs.includes(MAINTENANCE_ENQUIRY_VIEW_KEY) || subs.includes(MAINTENANCE_ENQUIRY_LEGACY_VIEW_KEY);
  return hasView && !hasEdit;
}

/** Toggle a Maintenance Enquiry Master access-level key. Edit implies View; removing View removes Edit. */
export function toggleMaintenanceEnquiryAccessLevel(currentSubModules, key) {
  const list = Array.isArray(currentSubModules) ? [...currentSubModules] : [];
  const has = list.includes(key);
  const without = (keys) => list.filter((k) => !keys.includes(k));
  const both = [
    MAINTENANCE_ENQUIRY_VIEW_KEY,
    MAINTENANCE_ENQUIRY_EDIT_KEY,
    MAINTENANCE_ENQUIRY_LEGACY_VIEW_KEY,
    MAINTENANCE_ENQUIRY_LEGACY_EDIT_KEY,
  ];
  if (key === MAINTENANCE_ENQUIRY_EDIT_KEY) {
    return has
      ? without([MAINTENANCE_ENQUIRY_EDIT_KEY, MAINTENANCE_ENQUIRY_LEGACY_EDIT_KEY])
      : [...without(both), MAINTENANCE_ENQUIRY_VIEW_KEY, MAINTENANCE_ENQUIRY_EDIT_KEY];
  }
  if (key === MAINTENANCE_ENQUIRY_VIEW_KEY) {
    return has ? without(both) : [...without(both), MAINTENANCE_ENQUIRY_VIEW_KEY];
  }
  return list;
}

/** Enquiry Master tab ids the user may open (route guard first; KPI for managers and above). */
export function getOpenableMaintenanceEnquiryTabs(profile, accessibleModules, subModulePaths) {
  if (!isPathAllowed(MAINTENANCE_ENQUIRY_MASTER_PATH, accessibleModules || new Set(), subModulePaths)) return [];
  const role = normalizeAppRole(profile?.role);
  const canSeeKpi = [ROLES.MANAGER, ROLES.ADMIN, ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN_PRO].includes(role);
  return MAINTENANCE_ENQUIRY_TABS.filter((tab) => tab !== "enquiry-kpi" || canSeeKpi);
}

/** IEV Costing tabs the user may open and whose route the route guard also allows. */
export function getOpenableIevCostingTabs(profile, accessibleModules, subModulePaths) {
  return getAllowedIevCostingTabs(profile, accessibleModules).filter((tab) =>
    isPathAllowed(`/app/fire-tender/costing-hub/${tab}`, accessibleModules || new Set(), subModulePaths)
  );
}

/**
 * Projects — Contract Management pages (User Management level 3 under "Contract Management").
 */
export const PROJECTS_CONTRACT_PAGES = [
  {
    value: "projects.po.po-wo-sub-coordinator",
    tab: "po-wo-sub-coordinator",
    label: "PO/WO to Sub-Coordinator",
    paths: [
      "/app/projects/po/po-wo-sub-coordinator",
      "/app/projects/po/po-entry",
      "/app/projects/po/contact-log",
    ],
  },
  {
    value: "projects.po.budget",
    tab: "budget",
    label: "Budget",
    paths: ["/app/projects/po/budget"],
  },
  {
    value: "projects.po.expense",
    tab: "expense",
    label: "Expense",
    paths: ["/app/projects/po/expense"],
  },
];

/**
 * Contract Management tab ids the user may open.
 * Full Projects module, Contract Management sub-item, or no page keys → every page.
 * Otherwise only the ticked pages.
 */
export function getAllowedProjectsContractTabs(profile, accessibleModules) {
  const subs = parseAllowedSubModules(profile?.allowed_sub_modules);
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) {
    return PROJECTS_CONTRACT_PAGES.map((page) => page.tab);
  }
  if (accessibleModules?.has?.("projects")) return PROJECTS_CONTRACT_PAGES.map((page) => page.tab);
  if (subs.includes("projects.po")) return PROJECTS_CONTRACT_PAGES.map((page) => page.tab);
  const picked = PROJECTS_CONTRACT_PAGES.filter((page) => subs.includes(page.value));
  return (picked.length ? picked : PROJECTS_CONTRACT_PAGES).map((page) => page.tab);
}

/** Contract Management tabs the user may open and whose route the route guard also allows. */
export function getOpenableProjectsContractTabs(profile, accessibleModules, subModulePaths) {
  return getAllowedProjectsContractTabs(profile, accessibleModules).filter((tab) =>
    isPathAllowed(`/app/projects/po/${tab}`, accessibleModules || new Set(), subModulePaths)
  );
}

export const NAV_MODULE_TREE = [
  {
    value: "hr",
    label: "HR Site",
    subModules: [
      { value: "hr.dashboard",          label: "Dashboard",          pathPrefix: "/app/hr/dashboard" },
      {
        value: "hr.calling-master",
        label: "Recruitment",
        pathPrefix: "/app/hr/calling-master",
        // Checking the parent (hr.calling-master) implies workflow tabs only.
        // Opt-in tabs (Add Referral) must be granted with hr.recruitment.referral.
        // adminOnly tabs are hidden from this picker because Dropdown Master is
        // always controlled by role, not per-user grant.
        tabModules: RECRUITMENT_TAB_KEYS.filter((t) => !t.adminOnly && !t.adminScopeOnly).map((t) => ({
          value: t.value,
          label: t.label,
          pathPrefix: RECRUITMENT_TAB_PATHS[t.value],
          optIn: Boolean(t.optIn),
        })),
      },
      { value: "hr.salary-management",   label: "Payroll & compliance",  pathPrefix: "/app/hr/payroll/salary" },
      { value: "hr.people-management",   label: "People Management",  pathPrefix: "/app/people-management" },
      { value: "hr.site-attendance",     label: "Site Attendance",    pathPrefix: "/app/hr/site-attendance" },
    ],
  },
  {
    value: "compliance",
    label: "Compliance",
    subModules: [
      { value: "compliance.ifspl",    label: "IFSPL Employee Compliance", pathPrefix: "/app/ifsp-employee-compliance" },
      { value: "compliance.general",  label: "General Compliance",        pathPrefix: "/app/general-compliance" },
      { value: "compliance.payroll",  label: "Payroll Compliance",        pathPrefix: "/app/compliance" },
    ],
  },
  {
    value: "admin",
    label: "IN-House HR/Admin",
    subModules: [
      { value: "admin.dashboard",        label: "Dashboard",                  pathPrefix: "/app/admin/dashboard" },
      {
        value: ADMIN_RECRUITMENT_SUBMODULE_KEY,
        label: "Recruitment Module",
        pathPrefix: ADMIN_RECRUITMENT_INDEX_PATH,
        optIn: true,
        tabModules: ADMIN_RECRUITMENT_TAB_KEYS.filter((t) => !t.adminOnly).map((t) => ({
          value: t.value,
          label: t.label,
          pathPrefix: ADMIN_RECRUITMENT_TAB_PATHS[t.value],
          optIn: Boolean(t.optIn),
        })),
      },
      { value: EMPLOYEE_MASTER_SUBMODULE_KEY, label: "Employee Master",        pathPrefix: EMPLOYEE_MASTER_PATH_PREFIX },
      { value: "admin.employee",         label: "Employee Administration",     pathPrefix: "/app/admin/employee" },
      {
        value: PROBATION_REVIEWS_SUBMODULE_KEY,
        label: "Probation Reviews",
        pathPrefix: PROBATION_REVIEWS_APP_PATH,
        // Explicit-only: never implied by the Admin module. L1 managers still open via roster.
        optIn: true,
        tabModules: [
          {
            value: PROBATION_VIEW_ALL_KEY,
            label: "View All Probation Reviews",
            optIn: true,
            badge: "master",
            master: true,
          },
        ],
      },
      { value: "admin.salary-admin",     label: "Salary Admin",               pathPrefix: "/app/admin/salary-admin" },
      { value: RULES_CONSOLE_SUBMODULE_KEY, label: "Rules Console",          pathPrefix: "/app/admin/rules-console", optIn: true },
      {
        value: PETTY_CASH_SUBMODULE_KEY,
        label: "Petty Cash",
        pathPrefix: PETTY_CASH_APP_PATH,
        // Explicit-only: never implied by the Admin module or any role; tick it in User Management.
        optIn: true,
        tabModules: [
          { value: PETTY_CASH_MANAGE_MASTERS_KEY, label: "Manage Overhead & Vendor Masters", optIn: true, badge: "master", master: true },
        ],
      },
      { value: "admin.store",            label: "Store & Issue Control",       pathPrefix: "/app/admin/store" },
      { value: "admin.gate",             label: "Gate Pass & Movement",        pathPrefix: "/app/admin/gate" },
      { value: "admin.misc",             label: "Miscellaneous Admin",         pathPrefix: "/app/admin/misc" },
      { value: "admin.alerts",           label: "Alerts & Notifications",      pathPrefix: "/app/admin/alerts-notifications" },
      { value: "admin.reports",          label: "Reports & Analytics",         pathPrefix: "/app/admin/reports-analytics" },
      { value: "admin.settings",         label: "Settings / Masters",          pathPrefix: "/app/admin/settings-masters" },
    ],
  },
  {
    value: "commercialMt",
    label: "Commercial — Manpower / Training",
    subModules: [
      { value: "commercialMt.dashboard",         label: "Dashboard",                  pathPrefix: "/app/commercial/manpower-training/dashboard" },
      { value: "commercialMt.enquiry",           label: "Enquiry",                    pathPrefix: "/app/manpower" },
      { value: "commercialMt.internal-quotation",label: "Internal Quotation",         pathPrefix: "/app/manpower/internal-quotation" },
      { value: "commercialMt.quotation",         label: "Quotation",                  pathPrefix: "/app/manpower/quotation" },
      { value: "commercialMt.configuration",     label: "Manpower Configuration",     pathPrefix: "/app/manpower/configuration" },
      { value: "commercialMt.po-entry",          label: "Contract Management",        pathPrefix: "/app/commercial/manpower-training/po-entry" },
      { value: "commercialMt.contact-log",       label: "Contact Log",                pathPrefix: "/app/commercial/manpower-training/contact-log" },
      { value: "commercialMt.fire-tender-management", label: "Fire Tender Management", pathPrefix: "/app/commercial/manpower-training/fire-tender-management" },
    ],
  },
  {
    value: "commercialRm",
    label: "R&M",
    subModules: [
      { value: "commercialRm.dashboard",          label: "Dashboard",              pathPrefix: "/app/commercial/rm-mm-amc-iev/dashboard" },
      { value: "commercialRm.enquiry",            label: "Enquiry",                pathPrefix: "/app/commercial/rm-mm-amc-iev/manpower-management" },
      { value: "commercialRm.internal-quotation", label: "Internal Quotation",     pathPrefix: "/app/commercial/rm-mm-amc-iev/internal-quotation" },
      { value: "commercialRm.po-entry",           label: "PO Entry",               pathPrefix: "/app/commercial/rm-mm-amc-iev/po-entry" },
      { value: "commercialRm.contact-log",        label: "Contact Log",            pathPrefix: "/app/commercial/rm-mm-amc-iev/contact-log" },
      { value: "commercialRm.po-at-glance",       label: "PO At Glance",           pathPrefix: "/app/commercial/rm-mm-amc-iev/po-at-glance" },
    ],
  },
  {
    value: "marketing",
    label: "Marketing",
    subModules: [
      { value: "marketing.dashboard",       label: "Marketing Dashboard",       pathPrefix: "/app/marketing" },
      { value: "marketing.lead-dashboard",  label: "Lead Dashboard",            pathPrefix: "/app/marketing/lead-dashboard" },
      { value: "marketing.lead-master",     label: "Lead Master",               pathPrefix: "/app/marketing/lead-master" },
      { value: "marketing.client-master",   label: "Client Master",             pathPrefix: "/app/marketing/client-master" },
      { value: "marketing.enquiry-master",  label: "Enquiry Master",            pathPrefix: "/app/marketing/enquiry-master" },
      { value: "marketing.quotation",       label: "Quotation Tracker",         pathPrefix: "/app/marketing/quotation-tracker" },
      { value: "marketing.purchase-orders", label: "Purchase Orders",           pathPrefix: "/app/marketing/purchase-orders" },
      { value: "marketing.po-at-glance",    label: "PO At Glance",              pathPrefix: "/app/marketing/po-at-glance" },
      { value: "marketing.follow-up",       label: "Follow-up Planner",         pathPrefix: "/app/marketing/follow-up-planner" },
      { value: "marketing.product-catalog", label: "Product Catalogs",          pathPrefix: "/app/marketing/product-catalog" },
      { value: "marketing.expo-seminar",    label: "Expo & Seminar",            pathPrefix: "/app/marketing/expo-seminar" },
      { value: "marketing.gst",             label: "GST Documents",             pathPrefix: "/app/marketing/gst-upload" },
      { value: "marketing.mail-template",   label: "Marketing Mail Template",   pathPrefix: "/app/marketing/mail-templates" },
      { value: "marketing.reports",         label: "Reports & Analytics",       pathPrefix: "/app/marketing/reports-analytics" },
    ],
  },
  {
    value: "maintenance",
    label: "Maintenance",
    subModules: [
      { value: "maintenance.dashboard",       label: "Maintenance Dashboard",  pathPrefix: "/app/maintenance" },
      { value: "maintenance.enquiry-master",  label: "Enquiry Master",         pathPrefix: "/app/maintenance/enquiry-master" },
      { value: "maintenance.quotation",       label: "Quotation Tracker",      pathPrefix: "/app/maintenance/quotation-tracker" },
      { value: "maintenance.follow-up",       label: "Follow-up Planner",      pathPrefix: "/app/maintenance/follow-up-planner" },
      { value: "maintenance.client-master",   label: "Client Master",          pathPrefix: "/app/maintenance/client-master" },
      { value: "maintenance.product-catalog", label: "Product Catalog",        pathPrefix: "/app/maintenance/product-catalog" },
      { value: "maintenance.purchase-orders", label: "Purchase Orders",        pathPrefix: "/app/maintenance/purchase-orders" },
      { value: "maintenance.mm-po-entry",     label: "M&M PO Entry",           pathPrefix: "/app/maintenance/mm-po-entry" },
      { value: "maintenance.po-at-glance",    label: "PO At Glance",           pathPrefix: "/app/maintenance/po-at-glance" },
      { value: "maintenance.expo-seminar",    label: "Expo & Seminar",         pathPrefix: "/app/maintenance/expo-seminar" },
      { value: "maintenance.gst",             label: "GST Documents",          pathPrefix: "/app/maintenance/gst-upload" },
      { value: "maintenance.mail-template",   label: "Mail Template",          pathPrefix: "/app/maintenance/mail-templates" },
      { value: "maintenance.reports",         label: "Reports & Analytics",    pathPrefix: "/app/maintenance/reports-analytics" },
    ],
  },
  {
    value: "billing",
    label: "Billing",
    subModules: [
      { value: "billing.dashboard",     label: "Billing Dashboard",    pathPrefix: "/app/billing" },
      { value: "billing.create",        label: "Create Invoice",       pathPrefix: "/app/billing/create-invoice" },
      { value: "billing.add-on",        label: "Add-On Invoices",      pathPrefix: "/app/billing/add-on-invoices" },
      { value: "billing.manage",        label: "Manage Invoices",      pathPrefix: "/app/billing/manage-invoices" },
      { value: "billing.e-invoice",     label: "Generated E-Invoice",  pathPrefix: "/app/billing/generated-e-invoice" },
      { value: "billing.credit-notes",  label: "Credit/Debit Notes",   pathPrefix: "/app/billing/credit-notes" },
      { value: "billing.reports",       label: "Reports",              pathPrefix: "/app/billing/reports" },
      { value: "billing.tracking",      label: "Tracking",             pathPrefix: "/app/billing/tracking" },
      { value: "billing.notifications", label: "Notifications",        pathPrefix: "/app/billing/notifications" },
      { value: "billing.tracker",       label: "Billing Tracker",      pathPrefix: "/app/billing/tracker" },
    ],
  },
  {
    value: "operations",
    label: "Site Operations",
    subModules: [
      { value: "operations.manpower", label: "Manpower Operations", pathPrefix: "/app/operations" },
    ],
  },
  {
    // Top-level Fleet Management. Page key stays `operations.fleet` so existing
    // allowed_sub_modules grants keep working without migrating profiles.
    value: FLEET_MODULE_KEY,
    label: "Fleet Management",
    subModules: [
      {
        value: FLEET_SUBMODULE_KEY,
        label: "Fleet Management",
        pathPrefix: FLEET_APP_PATH,
      },
    ],
  },
  {
    value: "projects",
    label: "Projects",
    // Sidebar order: Dashboard → Enquiry → Quotation → PO at Glance → Contract → Management → Billing → Reports
    subModules: [
      { value: "projects.dashboard", label: "Project Dashboard", pathPrefix: "/app/projects/dashboard" },
      {
        value: TASK_ALLOTMENT_SUBMODULE_KEY,
        label: "Task Allotment",
        pathPrefix: TASK_ALLOTMENT_APP_PATH,
        // Project Dashboard access also opens Task Allotment (as before). Tab access (Dashboard /
        // Task Register / Employee View) and L1 approvers are set in Task Allotment → Access.
        tabModules: [
          { value: TASK_ALLOTMENT_MASTER_KEY, label: "Master Access — Employee Workload Master", optIn: true, badge: "master", master: true },
        ],
      },
      {
        value: "projects.enquiry",
        label: "Enquiry Master",
        pathPrefix: "/app/projects/enquiry",
        // Page-wise access: ticking Enquiry Master grants every page; otherwise only the ticked pages.
        tabModules: PROJECTS_ENQUIRY_PAGES.map(({ value, label, optIn }) => ({ value, label, optIn: Boolean(optIn) })),
      },
      { value: "projects.quotation-master", label: "Quotation Master", pathPrefix: "/app/projects/quotation" },
      { value: "projects.po-at-glance", label: "PO At Glance", pathPrefix: "/app/projects-po-at-glance" },
      {
        value: "projects.po",
        label: "Contract Management",
        pathPrefix: "/app/projects/po",
        // Page-wise access: ticking Contract Management grants every page; otherwise only the ticked pages.
        tabModules: PROJECTS_CONTRACT_PAGES.map(({ value, label }) => ({ value, label })),
      },
      { value: "projects.management", label: "Management / Planning", pathPrefix: "/app/projects-management" },
      { value: "projects.billing", label: "Billing", pathPrefix: "/app/projects-billing" },
      { value: "projects.reports", label: "Project Reports", pathPrefix: "/app/projects/reports" },
    ],
  },
  {
    value: "procurement",
    label: "Procurement",
    subModules: [],
  },
  {
    value: "amc",
    label: "AMC Management",
    subModules: [
      { value: "amc.dashboard",       label: "Dashboard",              pathPrefix: "/app/amc" },
      { value: "amc.customers",       label: "Customers",              pathPrefix: "/app/amc/customers" },
      { value: "amc.contracts",       label: "Contracts",              pathPrefix: "/app/amc/contracts" },
      { value: "amc.sites",           label: "Covered Sites",          pathPrefix: "/app/amc/sites" },
      { value: "amc.assets",          label: "Covered Assets",         pathPrefix: "/app/amc/assets" },
      { value: "amc.pm-schedule",     label: "PM Schedule",            pathPrefix: "/app/amc/pm-schedule" },
      { value: "amc.complaints",      label: "Complaint Calls",        pathPrefix: "/app/amc/complaints" },
      { value: "amc.visits",          label: "Service Visits",         pathPrefix: "/app/amc/visits" },
      { value: "amc.technicians",     label: "Technician Allocation",  pathPrefix: "/app/amc/technicians" },
      { value: "amc.service-reports", label: "Service Reports",        pathPrefix: "/app/amc/service-reports" },
      { value: "amc.alerts",          label: "Alerts & SLA",           pathPrefix: "/app/amc/alerts" },
      { value: "amc.reports",         label: "Reports",                pathPrefix: "/app/amc/reports" },
      { value: "amc.settings",        label: "Settings",               pathPrefix: "/app/amc/settings" },
    ],
  },
  {
    value: "finance",
    label: "Finance/Accounts",
    subModules: [
      {
        value: "finance.pl",
        label: "P&L",
        pathPrefix: "/app/accounts-finance",
        // Opt-in site-type scope: when set, P&L only shows those site types.
        tabModules: [
          { value: "finance.pl.fire", label: "Fire", optIn: true, badge: "sites" },
          { value: "finance.pl.safety", label: "Safety", optIn: true, badge: "sites" },
        ],
      },
      {
        // Opt-in: never implied by the Finance module or "all pages" (the database grants P&L only with these keys).
        value: PNL_SUBMODULE_KEY,
        label: "P&L (new module)",
        pathPrefix: PNL_APP_PATH,
        optIn: true,
        tabModules: [
          { value: "pnl.fire", label: "Fire", optIn: true, badge: "sites" },
          { value: "pnl.safety", label: "Safety", optIn: true, badge: "sites" },
        ],
      },
      {
        value: "finance.bank-formats",
        label: "Bank formats",
        pathPrefix: "/app/accounts-finance/bank-formats",
      },
      {
        value: FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY,
        label: "Master PO At Glance",
        pathPrefix: FINANCE_MASTER_PO_AT_GLANCE_PATH,
        // Opt-in: Super Admins always; otherwise only users ticked for this page in User Management.
        optIn: true,
      },
    ],
  },
  {
    value: "fireTender",
    label: "IEV",
    subModules: [
      { value: "fireTender.dashboard",       label: "IEV Dashboard",            pathPrefix: "/app/fire-tender" },
      {
        value: "fireTender.costing",
        label: "IEV Costing",
        pathPrefix: "/app/fire-tender/costing-hub",
        // Page-wise access: ticking IEV Costing grants every page; otherwise only the ticked pages.
        tabModules: IEV_COSTING_PAGES.map(({ value, label, extras }) => ({ value, label, extras })),
      },
      { value: "fireTender.manufacturing",   label: "IEV Manufacturing",        pathPrefix: "/app/fire-tender-manufacturing" },
    ],
  },
  {
    value: "itIs",
    label: "IT/IS",
    subModules: [
      {
        value: "itIs.helpdesk",
        label: "Software Support — Raise / My Tickets",
        pathPrefix: "/app/it-support/software",
      },
      {
        value: "itIs.helpdesk-agent",
        label: "Software Support — Agent (Dashboard / Queue)",
        pathPrefix: "/app/it-support/software",
      },
      {
        value: "itIs.helpdesk-admin",
        label: "Software Support — Admin (Masters / Reports)",
        pathPrefix: "/app/it-support/software",
      },
      {
        value: HARDWARE_SUPPORT_PARENT_KEY,
        label: "Hardware Support",
        pathPrefix: "/app/it-support/hardware",
        // Page-wise access: ticking Hardware Support grants every page; otherwise only the ticked pages.
        tabModules: HARDWARE_SUPPORT_PAGES.map(({ value, label }) => ({ value, label })),
      },
      { value: "itIs.subscriptions", label: "Software Subscriptions (View / Update / Delete)", pathPrefix: "/app/software-subscriptions-reminders" },
      { value: "itIs.api-health", label: "API Health", pathPrefix: "/app/api-health" },
    ],
  },
  {
    value: "indusLms",
    label: "Indus LMS / Trainings",
    subModules: [
      {
        value: "indusLms.trainings",
        label: "Trainings (admin)",
        pathPrefix: "/app/indus-lms",
      },
      {
        value: "indusLms.admin",
        label: "LMS Admin",
        pathPrefix: "/app/indus-lms",
      },
      {
        value: "indusLms.learn",
        label: "My Learning",
        pathPrefix: "/app/my-learning",
      },
    ],
  },
  {
    value: "crmOutreach",
    label: "Mail Outreach",
    subModules: [
      { value: CRM_OUTREACH_CLIENT_SUBMODULE_KEY, label: "Client Mail Outreach", pathPrefix: "/app/crm-outreach" },
      { value: CRM_OUTREACH_INHOUSE_SUBMODULE_KEY, label: "In-House Mail Outreach", pathPrefix: "/app/crm-outreach" },
    ],
  },
  {
    value: "qa",
    label: "QA",
    subModules: [
      { value: "qa.dashboard", label: "Dashboard", pathPrefix: "/app/qa" },
      { value: "qa.requests", label: "Requests", pathPrefix: "/app/qa/requests" },
      { value: "qa.cases", label: "Test cases", pathPrefix: "/app/qa/cases" },
      { value: "qa.execution", label: "Execution", pathPrefix: "/app/qa/execution" },
      { value: "qa.defects", label: "Defects", pathPrefix: "/app/qa/defects" },
      { value: "qa.traceability", label: "Traceability", pathPrefix: "/app/qa/traceability" },
      { value: "qa.release-gate", label: "Release gate", pathPrefix: "/app/qa/release-gate" },
      { value: "qa.audit", label: "Audit trail", pathPrefix: "/app/qa/audit" },
      { value: "qa.standards", label: "Standards & rules", pathPrefix: "/app/qa/standards" },
      { value: "qa.manual", label: "User manual", pathPrefix: "/app/qa/manual" },
    ],
  },
  {
    value: CONFERENCE_ROOMS_MODULE_KEY,
    label: "Conference Rooms",
    subModules: [
      {
        value: CONFERENCE_ROOMS_SUBMODULE_KEY,
        label: "Open to all users — Dashboard, Book a room, My bookings",
        pathPrefix: CONFERENCE_ROOMS_APP_PATH,
      },
      // Rooms & admin is Super Admin only in app + SQL; not granted via User Management.
    ],
  },
];

/** Module keys that appear in the sidebar (for extra module checklist and access checks). Derived from NAV_MODULE_TREE. */
export const MODULES = NAV_MODULE_TREE.map(({ value, label }) => ({ value, label }));

/** Path prefixes that belong to each module (for route guard). */
export const MODULE_PATH_PREFIXES = {
  overview: ["/app/dashboard"],
  hr: ["/app/hr", "/app/hr/payroll/salary", "/app/salary", "/app/people-management", "/app/hr/site-attendance"],
  compliance: ["/app/ifsp-employee-compliance", "/app/general-compliance", "/app/compliance"],
  admin: ["/app/admin", "/app/ifsp-employee", "/app/store-inventory", "/app/gate-pass"],
  // Legacy bucket: Sales historically owned /manpower + /commercial routes.
  // Keep this broad so refresh/deep-links don't get redirected to /app/dashboard.
  sales: ["/app/manpower", "/app/commercial"],
  marketing: ["/app/marketing"],
  maintenance: ["/app/maintenance"],
  /** Commercial — Manpower / Training (includes legacy manpower module routes) */
  commercialMt: ["/app/commercial/manpower-training", "/app/commercial/manpower", "/app/manpower"],
  /** R&M */
  commercialRm: ["/app/commercial/rm-mm-amc-iev"],
  billing: ["/app/billing"],
  tracking: ["/app/billing/tracking"],
  // Legacy: full Site Operations (`operations`) still covers Fleet routes so existing
  // allowed_modules grants are not revoked. New grants use the top-level `fleet` module.
  operations: ["/app/operations", "/app/fire-tender-vehicle-management"],
  [FLEET_MODULE_KEY]: [FLEET_APP_PATH],
  projects: [
    "/app/projects/dashboard",
    "/app/projects/reports",
    "/app/projects/po",
    "/app/projects/enquiry",
    "/app/projects/quotation",
    "/app/projects-management",
    "/app/projects-billing",
    "/app/projects-po-at-glance",
  ],
  procurement: ["/app/procurement"],
  amc: ["/app/amc"],
  finance: [
    "/app/accounts-finance",
  ],
  fireTender: ["/app/fire-tender", "/app/fire-tender-manufacturing"],
  indusLms: ["/app/indus-lms", "/app/indus-lms-trainings", "/app/my-learning"],
  crmOutreach: ["/app/crm-outreach"],
  qa: ["/app/qa"],
  [CONFERENCE_ROOMS_MODULE_KEY]: [CONFERENCE_ROOMS_APP_PATH],
  settings: ["/app/settings"],
  userManagement: ["/app/user-management", "/app/all-employees"],
  softwareSubscriptions: ["/app/software-subscriptions-reminders"],
  /** IT/IS team home — subscriptions, API health, and helpdesk. */
  itIs: ["/app/software-subscriptions-reminders", "/app/api-health", "/app/it-support"],
};

/**
 * Canonical post-login URLs — must match registered routes in App.jsx.
 * Used for landing navigation only; MODULE_PATH_PREFIXES still governs route guards.
 */
export const MODULE_LANDING_PATHS = {
  overview: "/app/dashboard",
  settings: "/app/settings",
  hr: "/app/hr",
  compliance: "/app/ifsp-employee-compliance",
  admin: "/app/admin/dashboard",
  sales: "/app/manpower",
  marketing: "/app/marketing",
  maintenance: "/app/maintenance",
  commercialMt: "/app/commercial/manpower-training/po-entry",
  commercialRm: "/app/commercial/rm-mm-amc-iev/po-entry",
  billing: "/app/billing",
  tracking: "/app/billing/tracking",
  operations: "/app/operations",
  [FLEET_MODULE_KEY]: FLEET_APP_PATH,
  projects: "/app/projects/po/po-entry",
  procurement: "/app/procurement",
  amc: "/app/amc",
  finance: "/app/accounts-finance/reports/site-ledger",
  fireTender: "/app/fire-tender",
  indusLms: "/app/indus-lms",
  crmOutreach: "/app/crm-outreach",
  qa: "/app/qa",
  [CONFERENCE_ROOMS_MODULE_KEY]: `${CONFERENCE_ROOMS_APP_PATH}/dashboard`,
  itIs: "/app/software-subscriptions-reminders",
  userManagement: "/app/user-management",
  softwareSubscriptions: "/app/software-subscriptions-reminders",
};

const SUPER_ADMIN_ONLY_MODULES = new Set(["userManagement", "softwareSubscriptions"]);
const SCOPED_ROLE_MODULES = new Set([ROLES.EXECUTIVE, ROLES.MANAGER]);

/** Fire Tender (tenders, costing, quotations, configuration, manufacturing UI) — not part of generic/Admin bundles. */
const FIRE_TENDER_MODULE_KEY = "fireTender";

/**
 * Map User Management `team` values to real module keys in MODULE_PATH_PREFIXES.
 * e.g. TEAMS uses "commercial" but routes are under commercialMt / commercialRm.
 */
const TEAM_VALUE_ALIASES = {
  commercial: "commercialMt",
  firetender: FIRE_TENDER_MODULE_KEY,
  production: FIRE_TENDER_MODULE_KEY,
  itis: "itIs",
  it_is: "itIs",
  "it/is": "itIs",
  "it-is": "itIs",
};

/** Employee Master department labels → ERP module keys (null = no app module for that department). */
const DEPARTMENT_TO_MODULE_KEY = {
  administration: "admin",
  "administration-ftc": FIRE_TENDER_MODULE_KEY,
  commercial: "commercialMt",
  finance: "finance",
  "finance/accounts": "finance",
  hr: "hr",
  "dahej-hr": "hr",
  compliance: "compliance",
  operations: "operations",
  "information system": "itIs",
  "information systems": "itIs",
  management: "admin",
  marketing: "marketing",
  maintenance: "maintenance",
  procurement: "procurement",
  projects: "projects",
  "r&m": "commercialRm",
  "projects-ftc": FIRE_TENDER_MODULE_KEY,
  "production-ftc": FIRE_TENDER_MODULE_KEY,
  "emergency response team-ftc": FIRE_TENDER_MODULE_KEY,
  "maintenance-ftc": "maintenance",
  billing: "billing",
  tracking: "tracking",
  amc: "amc",
  sales: "sales",
  "fire tender": FIRE_TENDER_MODULE_KEY,
  "it/is": "itIs",
  "indus lms / trainings": "indusLms",
  "indus lms": "indusLms",
  commercialmt: "commercialMt",
  commercialrm: "commercialRm",
};

function normalizeDeptLabelKey(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function isRoutableModuleKey(key) {
  return Boolean(key && MODULE_PATH_PREFIXES[key]);
}

/**
 * Map profile `team` (Employee Master department label or legacy module key) to a routable module key.
 * Returns null when the department has no connected ERP module.
 */
export function resolveTeamModuleKey(teamRaw) {
  const label = String(teamRaw || "").trim();
  if (!label) return null;

  const deptKey = normalizeDeptLabelKey(label);
  if (Object.prototype.hasOwnProperty.call(DEPARTMENT_TO_MODULE_KEY, deptKey)) {
    const mapped = DEPARTMENT_TO_MODULE_KEY[deptKey];
    return mapped && isRoutableModuleKey(mapped) ? mapped : null;
  }

  const normalized = normalizeTeamModuleKey(label);
  return isRoutableModuleKey(normalized) ? normalized : null;
}

export function teamHasMappedModule(teamRaw) {
  return Boolean(resolveTeamModuleKey(teamRaw));
}

/**
 * Canonical module key for routing/RLS (case-insensitive; fixes "Billing" vs "billing").
 */
export function normalizeTeamModuleKey(raw) {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return "";
  if (TEAM_VALUE_ALIASES[t]) return TEAM_VALUE_ALIASES[t];
  const exact = Object.keys(MODULE_PATH_PREFIXES).find((k) => k.toLowerCase() === t);
  if (exact) return exact;
  return t;
}

function userHasFireTenderTeam(profile) {
  return (
    resolveTeamModuleKey(profile?.team) === FIRE_TENDER_MODULE_KEY ||
    normalizedAllowedModuleKeys(profile).includes(FIRE_TENDER_MODULE_KEY)
  );
}

/**
 * Remove Fire Tender from the module set unless the user is Super Admin or the module is explicitly selected.
 */
function applyFireTenderModuleGate(profile, moduleSet) {
  if (!moduleSet?.delete) return;
  const role = profile?.role;
  if (role === ROLES.SUPER_ADMIN_PRO || role === ROLES.SUPER_ADMIN) return;
  const hasFireTenderModule =
    userHasFireTenderTeam(profile) ||
    normalizedAllowedModuleKeys(profile).includes(FIRE_TENDER_MODULE_KEY);
  if (hasFireTenderModule) return;
  moduleSet.delete(FIRE_TENDER_MODULE_KEY);
}

function normalizedAllowedModuleKeys(profile) {
  return (profile?.allowed_modules || [])
    .map((m) => normalizeTeamModuleKey(m))
    .filter((key) => isRoutableModuleKey(key));
}

function hasAssignedScopedModules(profile, userMetadata = null) {
  const hasSubModules = getEffectiveAllowedSubModules(profile, userMetadata).length > 0;
  return Boolean(resolveTeamModuleKey(profile?.team) || normalizedAllowedModuleKeys(profile).length || hasSubModules);
}

/**
 * True when the profile already has ERP access (team, modules, or Super Admin).
 * A stuck `module_access_pending` flag must not hide those assignments.
 */
export function profileHasAssignedAccess(profile) {
  const normalized = normalizeAccessProfile(profile);
  if (
    normalized.role === ROLES.SUPER_ADMIN ||
    normalized.role === ROLES.SUPER_ADMIN_PRO
  ) {
    return true;
  }
  return hasAssignedScopedModules({ ...profile, ...normalized });
}

/** JWT/signup stub: pending, no team, no modules. Must never replace a real profile. */
export function isEmptyPendingAccessStub(profile) {
  if (!profile || typeof profile !== "object") return true;
  if (profile.module_access_pending !== true) return false;
  return !profileHasAssignedAccess(profile);
}

function buildScopedModuleSet(profile, { includeOverview = false } = {}) {
  const scoped = new Set(includeOverview ? ["overview", "settings"] : ["settings"]);
  const teamKey = resolveTeamModuleKey(profile?.team);
  if (
    teamKey &&
    !(teamKey === "hr" && hasHrSectionScope(profile)) &&
    !(teamKey === "admin" && hasAdminSectionScope(profile))
  ) {
    scoped.add(teamKey);
  }
  normalizedAllowedModuleKeys(profile).forEach((key) => scoped.add(key));
  SUPER_ADMIN_ONLY_MODULES.forEach((m) => scoped.delete(m));
  applyFireTenderModuleGate(profile, scoped);
  return scoped;
}

/**
 * Pick a safe landing path for users who don't have `overview` access.
 * Preference: user's team module (normalized) → allowed_modules → stable rest → settings → dashboard.
 * Executive/Manager never use "first key in Set" (which was often `hr`) when team/allowed are set wrong.
 */
export function getLandingPathForUser(userProfile, accessibleModules) {
  const mods = accessibleModules && accessibleModules.size ? accessibleModules : new Set();

  const pickLanding = (modKey) => {
    if (!modKey || !mods.has(modKey)) return null;
    return MODULE_LANDING_PATHS[modKey] || null;
  };

  const pickFirstPrefix = (modKey) => pickLanding(modKey);

  const role = normalizeAppRole(userProfile?.role);
  const teamKey = resolveTeamModuleKey(userProfile?.team);
  const allowedKeys = normalizedAllowedModuleKeys(userProfile);

  const tryKey = (k) => {
    if (!k || !mods.has(k)) return null;
    return pickFirstPrefix(k);
  };

  // 1) Primary team (normalized)
  const fromTeam = tryKey(teamKey);
  if (fromTeam) return fromTeam;
  if (teamKey === "hr" && hasHrSectionScope(userProfile)) {
    const hrHome = firstHrSectionPath(userProfile, mods);
    if (hrHome) return hrHome;
  }
  if (teamKey === "admin" && hasAdminSectionScope(userProfile)) {
    const adminHome = firstAdminSectionPath(userProfile, mods);
    if (adminHome) return adminHome;
  }

  // 2) Explicit extra modules from User Management
  for (const k of allowedKeys) {
    const p = tryKey(k);
    if (p) return p;
  }

  // 3) Executive / Manager with no team + no allowed_modules: Settings-only (or overview if somehow granted).
  if (
    (role === ROLES.EXECUTIVE || role === ROLES.MANAGER) &&
    !teamKey &&
    allowedKeys.length === 0
  ) {
    if (mods.has("overview")) return "/app/dashboard";
    if (mods.has("settings")) return pickLanding("settings") || "/app/settings";
    return "/app/settings";
  }

  // 4) Executive / Manager: stable module order — never land on dashboard without overview.
  if (role === ROLES.EXECUTIVE || role === ROLES.MANAGER) {
    const rest = [...mods]
      .filter(
        (k) =>
          k !== "overview" &&
          k !== "settings" &&
          !SUPER_ADMIN_ONLY_MODULES.has(k) &&
          k !== teamKey &&
          !allowedKeys.includes(k),
      )
      .sort();
    for (const k of rest) {
      const p = pickLanding(k);
      if (p) return p;
    }
    if (mods.has("settings")) return pickLanding("settings") || "/app/settings";
    if (mods.has("overview")) return "/app/dashboard";
    const partialPaths = getAccessibleSubModulePaths(userProfile);
    if (partialPaths.size) return [...partialPaths].sort()[0];
    return "/app/settings";
  }

  // 5) Other roles: first non-overview module in stable order
  const rest = [...mods]
    .filter((k) => k !== "overview" && k !== "settings" && !SUPER_ADMIN_ONLY_MODULES.has(k))
    .sort();
  for (const k of rest) {
    const p = pickLanding(k);
    if (p) return p;
  }

  if (mods.has("settings")) return pickLanding("settings") || "/app/settings";
  if (mods.has("overview")) return "/app/dashboard";

  const subPaths = getAccessibleSubModulePaths(userProfile);
  if (subPaths.size) {
    const sorted = [...subPaths].sort();
    return sorted[0];
  }

  return "/app/settings";
}

/**
 * Where to send the user immediately after login.
 * Admin + Super Admin → main dashboard (/app/dashboard).
 * Executive + Manager → first allowed team/module home via getLandingPathForUser.
 */
export function getLoginRedirectPath(userProfile, accessibleModules) {
  const role = normalizeAppRole(userProfile?.role);
  if (
    role === ROLES.ADMIN ||
    role === ROLES.SUPER_ADMIN ||
    role === ROLES.SUPER_ADMIN_PRO
  ) {
    return "/app/dashboard";
  }
  return getLandingPathForUser(userProfile, accessibleModules);
}

/** Manager needs one of these in `accessibleModules` to approve Commercial — Manpower/Training PO workflows. */
export const COMMERCIAL_MT_APPROVER_MODULE_KEYS = ["commercialMt", "sales"];

/** Manager needs one of these to approve R&M PO workflows. */
export const COMMERCIAL_RM_APPROVER_MODULE_KEYS = ["commercialRm", "sales"];

/** PO/WO approval in Projects → PO Entry (same workflow as Commercial R&M). */
export const PROJECTS_PO_APPROVER_MODULE_KEYS = ["projects", "sales"];

/** M&M PO approval from Maintenance → M&M PO Entry (same Commercial R&M workflow). */
export const MAINTENANCE_MM_PO_APPROVER_MODULE_KEYS = ["maintenance", "commercialRm", "sales"];

/** Tender approve/reject and costing → quotation approval in Fire Tender. */
export const FIRE_TENDER_APPROVER_MODULE_KEYS = ["fireTender"];

/** Finance Admin workflows (budget approval, master changes). */
export const FINANCE_ADMIN_MODULE_KEYS = ["finance"];

/**
 * Universal approval gate: Super Admin tiers and Admin approve anywhere; Managers only within listed module keys.
 * @param {{ role?: string }} userProfile - from AuthContext
 * @param {Set<string>|undefined|null} accessibleModules
 * @param {string[]} moduleKeysAnyOf - e.g. COMMERCIAL_MT_APPROVER_MODULE_KEYS or ["billing"]
 */
export function userCanApproveInModules(userProfile, accessibleModules, moduleKeysAnyOf) {
  const role = userProfile?.role;
  const keys = Array.isArray(moduleKeysAnyOf) ? moduleKeysAnyOf : [];

  if (
    role === ROLES.SUPER_ADMIN_PRO ||
    role === ROLES.SUPER_ADMIN
  ) {
    return true;
  }

  // Executives submit work for approval; they do not approve in-app workflows.
  if (role === ROLES.EXECUTIVE) return false;

  if ((role === ROLES.ADMIN || role === ROLES.MANAGER) && accessibleModules?.size) {
    return keys.some((k) => accessibleModules.has(k));
  }

  // Legacy profiles with no `role` in metadata/DB: anyone who can open the module may approve (previous behaviour for broad legacy access).
  if (!role && accessibleModules?.size) {
    return keys.some((k) => accessibleModules.has(k));
  }

  return false;
}

/**
 * Edit gate for module-scoped roles. Executives and Managers can edit anything inside
 * their selected Team / Extra modules; approvals remain Manager/Admin/Super Admin only.
 * @param {{ role?: string }} userProfile - from AuthContext
 * @param {Set<string>|undefined|null} accessibleModules
 * @param {string[]} moduleKeysAnyOf
 */
export function userCanEditInModules(userProfile, accessibleModules, moduleKeysAnyOf) {
  const role = userProfile?.role;
  const keys = Array.isArray(moduleKeysAnyOf) ? moduleKeysAnyOf : [];

  if (
    role === ROLES.SUPER_ADMIN_PRO ||
    role === ROLES.SUPER_ADMIN
  ) {
    return true;
  }

  if (
    role === ROLES.ADMIN ||
    role === ROLES.MANAGER ||
    role === ROLES.EXECUTIVE ||
    !role
  ) {
    return Boolean(accessibleModules?.size && keys.some((k) => accessibleModules.has(k)));
  }

  return false;
}

/**
 * Returns the set of module keys the user is allowed to access.
 * @param {{ role: string, team?: string, allowed_modules?: string[] }} profile - from user_metadata
 * @returns {Set<string>} - module keys (always includes 'settings'; Admin/Super Admin include 'overview')
 */
export function getAccessibleModules(profile) {
  const normalized = normalizeAccessProfile(profile);

  // Hard override: inactive accounts get no modules (including Super Admin).
  if (profile?.is_active === false || normalized.is_active === false) {
    return new Set();
  }

  // Pending only locks people who have not been assigned a team/modules yet.
  // Super Admin and already-assigned users keep their modules if the flag is stale.
  if (profile?.module_access_pending === true && !profileHasAssignedAccess(normalized)) {
    return new Set(['settings']);
  }

  const allModules = new Set([
    "overview",
    "settings",
    ...Object.keys(MODULE_PATH_PREFIXES).filter((k) => k !== "overview" && k !== "settings"),
  ]);

  // Staging QA: optional full access for every logged-in user (set VITE_STAGING_FULL_ACCESS=true in .env.staging)
  if (
    isStagingSupabaseProject() &&
    String(import.meta.env.VITE_STAGING_FULL_ACCESS || '').toLowerCase() === 'true'
  ) {
    return allModules;
  }

  // "overview" (main dashboard) is restricted to Admin + Super Admin only.
  // Everyone can still access Settings.
  const always = new Set(["settings"]);
  const accessProfile = { ...profile, ...normalized };

  if (!normalized.role) {
    return always;
  }
  if (normalized.role === ROLES.SUPER_ADMIN_PRO) return allModules;
  if (normalized.role === ROLES.SUPER_ADMIN) return allModules;

  // Admin/HOD with configured modules is scoped to those modules, with dashboard access.
  // Unassigned Admin (no mapped team / modules / sub-modules) gets Settings only.
  if (normalized.role === ROLES.ADMIN) {
    if (!hasAssignedScopedModules(accessProfile)) {
      return new Set(["settings"]);
    }
    const adminSet = buildScopedModuleSet(accessProfile, { includeOverview: true });
    applyFireTenderModuleGate(accessProfile, adminSet);
    return adminSet;
  }

  if (SCOPED_ROLE_MODULES.has(normalized.role)) {
    // Unassigned Executive/Manager: Settings only (no privilege-by-omission / legacy broad access).
    if (!hasAssignedScopedModules(accessProfile)) {
      return new Set(["settings"]);
    }
    return buildScopedModuleSet(accessProfile);
  }
  applyFireTenderModuleGate(accessProfile, always);
  return always;
}

/**
 * Check if path is allowed for the given set of accessible module keys.
 * Also checks sub-module path prefixes from the profile's allowed_sub_modules.
 *
 * ORDER OF CHECKS — important for tab-level granularity (review point #1):
 *   1. Hard gates (Salary Admin allowlist, /app/dashboard, /app/settings).
 *   2. Sub-module / tab-exact paths FIRST — prevents the parent module's broad startsWith
 *      prefix from short-circuiting past a more-restrictive tab-level block.
 *      Example: if the user only has hr.recruitment.candidates, we must NOT let the broad
 *      "hr" prefix (which might exist for another reason) silently open every tab.
 *   3. Full module path-prefix check (MODULE_PATH_PREFIXES) AFTER sub-module paths.
 *
 * For callers that pass a user with full "hr" module access, accessibleModules.has("hr")
 * is true and step 3 grants access to all /app/hr/* routes — tab-level checks are
 * irrelevant because they never reach step 2. Super Admin / Super Admin Pro are fully
 * covered via step 3 since getAccessibleModules() returns allModules for them.
 *
 * @param {string} pathname
 * @param {Set<string>} accessibleModules
 * @param {Set<string>} [subModulePaths] - result of getAccessibleSubModulePaths()
 * @param {{ email?: string } | null} [accessIdentity] - optional email for Salary Admin allowlist
 */
export function isPathAllowed(pathname, accessibleModules, subModulePaths, accessIdentity = null) {
  if (!pathname || !pathname.startsWith("/app")) return false;

  // Hard gate: Salary Admin only for allowlisted emails
  if (isSalaryAdminPath(pathname)) {
    return canAccessSalaryAdmin(accessIdentity, accessIdentity);
  }

  // Hard gate: full activity history is Super Admin / Super Admin Pro only
  if (isActivityLogAppPath(pathname)) {
    return canAccessActivityLog(accessIdentity);
  }

  // Payroll MIS for vertical heads: the page and database check report access themselves.
  if (normalizeAppPath(pathname) === "/app/admin/payroll-mis") return true;

  // Probation Reviews: L1 managers with reportees and HR (10935), not Admin module grants.
  // ProbationReviewsGuard and the indus_one probation RPCs decide access; this opens no other Admin path.
  if (isProbationReviewsAppPath(pathname)) return true;

  // Hard gate: Petty Cash is explicit-only — Super Admins (added to subModulePaths), or users granted
  // admin.petty-cash[.*] in User Management. The Admin module / Admin role alone never opens it.
  {
    const normalized = normalizeAppPath(pathname);
    if (normalized === PETTY_CASH_APP_PATH || normalized.startsWith(`${PETTY_CASH_APP_PATH}/`)) {
      return Boolean(subModulePaths?.has?.(PETTY_CASH_APP_PATH));
    }
  }

  // Hard gate: Compliance (Payroll, IFSPL, General) — allowlisted emails, or the section granted in User Management
  if (isCompliancePath(pathname)) {
    return canOpenCompliancePath(accessIdentity, accessIdentity, pathname);
  }

  // Hard gate: Enquiry Master KPI is opt-in — Super Admins, or users ticked for it in User Management.
  const normalizedForKpi = normalizeAppPath(pathname);
  if (normalizedForKpi === PROJECTS_ENQUIRY_KPI_PATH || normalizedForKpi.startsWith(`${PROJECTS_ENQUIRY_KPI_PATH}/`)) {
    return Boolean(subModulePaths?.has?.(PROJECTS_ENQUIRY_KPI_PATH));
  }

  // Hard gate: Master PO At Glance is opt-in — Super Admins, or users ticked for it in User Management.
  if (
    normalizedForKpi === FINANCE_MASTER_PO_AT_GLANCE_PATH
    || normalizedForKpi.startsWith(`${FINANCE_MASTER_PO_AT_GLANCE_PATH}/`)
  ) {
    return Boolean(subModulePaths?.has?.(FINANCE_MASTER_PO_AT_GLANCE_PATH));
  }

  if (accessibleModules.has("overview") && pathname === "/app/dashboard") return true;
  if (accessibleModules.has("settings") && pathname.startsWith("/app/settings")) return true;

  // Indus LMS learner: My Learning is open to every signed-in user (assignment checks are server-side).
  {
    const normalizedLms = normalizeAppPath(pathname);
    if (normalizedLms === "/app/my-learning" || normalizedLms.startsWith("/app/my-learning/")) {
      return true;
    }
  }

  // Conference Rooms: Dashboard / Book / My bookings open to every signed-in user.
  // Rooms & admin is Super Admin / Super Admin Pro only.
  if (pathname.startsWith("/app/conference-rooms") || pathname.startsWith("/app/admin/conference-rooms")) {
    const normalizedCr = normalizeAppPath(pathname);
    const role = normalizeAppRole(accessIdentity?.role);
    const isSa = role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO;
    if (
      normalizedCr === `${CONFERENCE_ROOMS_APP_PATH}/admin` ||
      normalizedCr.startsWith(`${CONFERENCE_ROOMS_APP_PATH}/admin/`)
    ) {
      return isSa;
    }
    return true;
  }

  // IT Support: hub + Raise + My Tickets (+ ticket detail) open to every signed-in user.
  // Queue / Dashboard / Masters / Reports stay grant-gated (or full itIs / Super Admin paths).
  if (pathname.startsWith("/app/it-support")) {
    const normalizedIt = normalizeAppPath(pathname);
    if (accessibleModules.has("itIs")) return true;
    const openExact = new Set([
      "/app/it-support",
      "/app/it-support/my",
      "/app/it-support/software/raise",
      "/app/it-support/hardware/raise",
    ]);
    if (openExact.has(normalizedIt) || normalizedIt.startsWith("/app/it-support/tickets")) {
      return true;
    }
    if (subModulePaths?.size) {
      for (const p of subModulePaths) {
        const prefix = normalizeAppPath(p);
        if (!prefix || !prefix.startsWith("/app/it-support")) continue;
        if (normalizedIt === prefix || normalizedIt.startsWith(`${prefix}/`)) return true;
      }
    }
    return false;
  }

  const normalizedPath = normalizeAppPath(pathname);

  // Hard gate: Admin In-house Recruitment is opt-in — never open via full Admin MODULE_PATH_PREFIXES.
  if (isCallingMasterPath(normalizedPath, ADMIN_RECRUITMENT_INDEX_PATH)) {
    for (const p of subModulePaths || []) {
      if (recruitmentPathMatches(normalizedPath, p, ADMIN_RECRUITMENT_INDEX_PATH)) return true;
    }
    return false;
  }

  // HR recruitment tab restrictions: calling-master routes use tab paths only,
  // not the broad MODULE_PATH_PREFIXES grant (prevents tab bypass).
  if (
    isCallingMasterPath(normalizedPath) &&
    subModulePathsIncludeRecruitment(subModulePaths)
  ) {
    for (const p of subModulePaths) {
      if (recruitmentPathMatches(normalizedPath, p, RECRUITMENT_INDEX_PATH)) return true;
    }
    return false;
  }

  // --- Step 2: sub-module / tab-exact paths checked BEFORE full-module prefixes ---
  if (subModulePaths?.size) {
    for (const p of subModulePaths) {
      const normalizedPrefix = normalizeAppPath(p);
      if (
        normalizedPrefix === RECRUITMENT_INDEX_PATH ||
        normalizedPrefix === ADMIN_RECRUITMENT_INDEX_PATH
      ) {
        if (normalizedPath === normalizedPrefix) return true;
        continue;
      }
      if (normalizedPath === normalizedPrefix) return true;
      if (normalizedPath.startsWith(`${normalizedPrefix}/`)) return true;
    }
  }

  // --- Step 3: full module path-prefix check ---
  for (const mod of accessibleModules) {
    const prefixes = MODULE_PATH_PREFIXES[mod];
    if (!prefixes) continue;
    for (const p of prefixes) {
      if (pathname.startsWith(p)) return true;
    }
  }

  // Phase 1 prototype: marketing module users can access CRM outreach routes.
  if (
    pathname.startsWith("/app/crm-outreach") &&
    (accessibleModules.has("crmOutreach") || accessibleModules.has("marketing"))
  ) {
    return true;
  }

  return false;
}

/**
 * Navigation pages (NAV_MODULE_TREE sub-module keys) that own an /app path — the longest
 * pathPrefix wins; pages sharing that prefix (e.g. Client / In-House Mail Outreach) are all returned.
 */
function getNavPageKeysForPath(pathname) {
  const path = normalizeAppPath(String(pathname || "").split(/[?#]/)[0]);
  let bestLen = -1;
  let keys = [];
  for (const mod of NAV_MODULE_TREE) {
    for (const sub of mod.subModules || []) {
      const prefix = sub.pathPrefix ? normalizeAppPath(sub.pathPrefix) : "";
      if (!prefix || (path !== prefix && !path.startsWith(`${prefix}/`))) continue;
      if (prefix.length > bestLen) {
        bestLen = prefix.length;
        keys = [sub.value];
      } else if (prefix.length === bestLen) {
        keys.push(sub.value);
      }
    }
  }
  return keys;
}

/** Navigation page that owns an /app path (most specific), or null. */
export function getNavPageKeyForPath(pathname) {
  return getNavPageKeysForPath(pathname)[0] ?? null;
}

/**
 * Menu / tab / card visibility for an in-app link — the same rule the sidebar uses.
 * A link is shown only when its navigation page is granted (canSeeSubModule) AND the
 * route guard opens the path (isPathAllowed). Recruitment pages follow their per-tab rules.
 * Paths no navigation page owns fall back to the route guard alone.
 * Read-only: never changes what the route guard allows.
 */
/**
 * The P&L (new module) page: Super Admin / Super Admin Pro, or any of the `pnl`, `pnl.fire`,
 * `pnl.safety` keys. One rule for the sidebar and every navigation list.
 */
export function canSeePnlPage(profile, accessibleModules, userMetadata = null) {
  const role = normalizeAppRole(profile?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.SUPER_ADMIN_PRO) return true;
  return [PNL_SUBMODULE_KEY, ...PNL_SCOPE_KEYS].some((k) =>
    canSeeSubModule(profile, accessibleModules || new Set(), k, userMetadata)
  );
}

export function canSeeNavPath(pathname, { profile, accessibleModules, subModulePaths, userMetadata = null } = {}) {
  const mods = accessibleModules || new Set();
  const email = userMetadata?.email || profile?.email || "";
  const identity = { ...(profile || {}), email };
  const meta = { ...(userMetadata || {}), email };
  const path = String(pathname || "").split(/[?#]/)[0];
  if (!isPathAllowed(path, mods, subModulePaths, identity)) return false;
  const keys = getNavPageKeysForPath(path);
  if (!keys.length) return true;
  return keys.some((key) => {
    if (key === PNL_SUBMODULE_KEY || PNL_SCOPE_KEYS.includes(key)) return canSeePnlPage(profile, mods, meta);
    if (key === HR_RECRUITMENT_FAMILY.parentKey) return hasAnyRecruitmentTabAccess(profile, mods, meta, "hr");
    if (key === ADMIN_RECRUITMENT_FAMILY.parentKey) return hasAnyRecruitmentTabAccess(profile, mods, meta, "admin");
    // Task Allotment still opens for Project Dashboard holders (its original access rule).
    if (NAV_PAGE_ALSO_OPENED_BY[key]) {
      return [key, ...NAV_PAGE_ALSO_OPENED_BY[key]].some((k) => canSeeSubModule(profile, mods, k, meta));
    }
    // Same rule as canAccessRulesConsole (rulesConsoleAccess.js), which the sidebar uses.
    if (key === RULES_CONSOLE_SUBMODULE_KEY) {
      const role = normalizeAppRole(profile?.role);
      return (
        getEffectiveAllowedSubModules(profile).includes(RULES_CONSOLE_SUBMODULE_KEY) ||
        ([ROLES.ADMIN, ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN_PRO].includes(role) && mods.has("admin"))
      );
    }
    return canSeeSubModule(profile, mods, key, meta);
  });
}
