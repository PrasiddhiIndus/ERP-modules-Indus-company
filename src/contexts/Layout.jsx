import React, { useState, useEffect, useMemo, Suspense, lazy } from "react";
import PageLoader from "../components/PageLoader";
import { Outlet, NavLink, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { useAuditConsole } from "../contexts/AuditConsoleContext";
import { ROLES, getLandingPathForUser, isPathAllowed, canSeeSubModule, isRecruitmentIndexPath, isAdminRecruitmentIndexPath, hasAnyRecruitmentTabAccess, getRecruitmentLandingPath, getOpenableIevCostingTabs, getOpenableProjectsEnquiryTabs, getOpenableProjectsContractTabs, FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY, getNavPageKeyForPath, TASK_ALLOTMENT_SUBMODULE_KEY } from "../config/roles";
import {
  canAccessSalaryAdmin,
  EMPLOYEE_MASTER_SUBMODULE_KEY,
} from "../pages/adminOperations/salaryAdmin/salaryAccess";
import { canAccessRulesConsole } from "../pages/adminOperations/rulesConsole/rulesConsoleAccess";
import { syncSalaryFiguresHidden } from "../pages/adminOperations/salaryAdmin/salaryPrivacy";
import { fetchMyMisAccess } from "../pages/adminOperations/salaryAdmin/mis/misDb";
import { useProbationReviewsAccess } from "../pages/adminOperations/probationReviews/probationAccess";
import { canViewPettyCash } from "../pages/adminOperations/pettyCash/pettyCashPermissions";
import { resolveItSupportAccess } from "../pages/itSupport/itSupportAccess";
import { INDUS_LOGO_SRC } from "../constants/branding.js";
import { resolveModule } from "../lib/activityDescriptors";
import ActivityLogDrawer from "../components/ActivityLogDrawer";
import { SALARY_SUB_NAV, salaryNavIsActive, salaryNavPath } from "../pages/hr/payroll/salary/salaryNav";
import { OPERATIONS_NAV, operationsNavHref, operationsNavIsActive } from "../pages/operations/navConfig";
import { MARKETING_NAV_ITEMS } from "../pages/marketing/marketingNav";
import {
  ADMIN_EMPLOYEE_SIDEBAR_PAGES,
  COMPLIANCE_PAYROLL_SIDEBAR_PAGES,
} from "../config/sidebarNavPages";
import PoApprovalBell from "../components/PoApprovalBell";
import SessionExpiryBanner from "../components/SessionExpiryBanner";
import CommandPalette from "../components/CommandPalette";
import { COMMAND_DESTINATIONS } from "../lib/commandDestinations";
import { prefetchRouteModule } from "../lib/routePrefetch";
import { prefetchAllDashboards } from "../lib/prefetchDashboards";
import { useTheme } from "./ThemeContext";
import { Breadcrumbs } from "../components/erpUi";

const EnquiryDueSoonPopup = lazy(() => import("../pages/projects/enquiry/EnquiryDueSoonPopup"));
const EnquiryOverduePopup = lazy(() => import("../pages/projects/enquiry/EnquiryOverduePopup"));
const EnquiryCompletedPopup = lazy(() => import("../pages/projects/enquiry/EnquiryCompletedPopup"));
const EnquiryEditDecisionPopup = lazy(() => import("../pages/projects/enquiry/EnquiryEditDecisionPopup"));
const QuotationStatusChangePopup = lazy(() => import("../pages/projects/quotation/QuotationStatusChangePopup"));
import { beginProjectsVisit, endProjectsVisit } from "../pages/projects/enquiry/enquiryPopupVisit";
import { canReceiveQuotationStatusNotifications } from "../pages/projects/quotation/quotationNotificationRoles";
import {
  LogOut,
  User,
  BarChart3,
  Activity,
  Settings,
  Truck,
  Users,
  ChevronDown,
  TrendingUp,
  FileText,
  DollarSign,
  Calendar,
  CalendarDays,
  Package,
  ShoppingCart,
  MapPin,
  Receipt,
  Receipt as ReceiptIcon,
  Car,
  CreditCard,
  Clock,
  UserCheck,
  Wrench,
  Calculator,
  FolderOpen,
  Shield,
  ClipboardCheck,
  Factory,
  UserPlus,
  CheckCircle,
  AlertTriangle,
  Home,
  Briefcase,
  Cog,
  LayoutDashboard,
  FileCheck,
  FileDigit,
  Bell,
  BookOpen,
  GraduationCap,
  History,
  Wallet,
  UserX,
  ClipboardList,
  Building2,
  PhoneCall,
  FileSpreadsheet,
  Mail,
  Headphones,
  SlidersHorizontal,
  Moon,
  Sun,
  PanelLeftClose,
  PanelLeft,
  Search as SearchIcon,
  HardHat,
  Hammer,
  FolderKanban,
  HeartPulse,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  Send,
  PiggyBank,
  Presentation,
  FileBarChart,
  Landmark,
  ScrollText,
  FileSignature,
  ListChecks,
  Fingerprint,
  Plane,
  Handshake,
  LayoutGrid,
} from "lucide-react";
import { AMC_NAV } from "../pages/amc/navConfig";

const SALARY_NAV_ICONS = {
  dashboard: LayoutDashboard,
  process: ClipboardCheck,
  employees: Users,
  held: Clock,
  loans: CreditCard,
  revisions: TrendingUp,
  reports: BarChart3,
  compliance: FileText,
  masters: Shield,
  setup: SlidersHorizontal,
  components: Package,
  formulas: Calculator,
};

/** Admin → Employee Administration first-level pages (keys = ADMIN_EMPLOYEE_SIDEBAR_PAGES[].value). */
const ADMIN_EMPLOYEE_NAV_ICONS = {
  "admin.employee.onboarding": UserPlus,
  "admin.employee.policies": ScrollText,
  "admin.employee.official-letters": FileSignature,
  "admin.employee.surveys": ListChecks,
  "admin.employee.attendance-inputs": Fingerprint,
  "admin.employee.attendance-daily": CalendarCheck,
  "admin.employee.national-holidays": CalendarDays,
  "admin.employee.leaves-permissions": CalendarClock,
  "admin.employee.tour-approvals": Plane,
  "admin.employee.leave-management": CalendarRange,
  "admin.employee.inactive": UserX,
  "admin.employee.exit-ff": Handshake,
};

/** Compliance → Payroll Compliance pages (keys = COMPLIANCE_PAYROLL_SIDEBAR_PAGES[].value). */
const COMPLIANCE_PAYROLL_NAV_ICONS = {
  "compliance.payroll.dashboard": LayoutDashboard,
  "compliance.payroll.forms": FileCheck,
  "compliance.payroll.process": ClipboardCheck,
};

/** AMC links reuse the AMC module's own nav icons (src/pages/amc/navConfig.js). */
const AMC_NAV_ICONS = Object.fromEntries(AMC_NAV.map((n) => [n.id, n.icon]));

/** Sidebar search results: icon of the module the destination belongs to. */
const NAV_GROUP_ICONS = {
  Overview: BarChart3,
  "IN-House HR/Admin": Cog,
  Commercial: Briefcase,
  "HR Site": UserCheck,
  "Site Operations": HardHat,
  "Fleet Management": Car,
  Projects: FolderKanban,
  Maintenance: Wrench,
  Marketing: TrendingUp,
  Procurement: ShoppingCart,
  Billing: Receipt,
  Compliance: Shield,
  IEV: Car,
  AMC: CalendarCheck,
  "IT / IS": Headphones,
  "Internal Utilities": LayoutGrid,
  System: Settings,
};

/** Sub-nav icon slot: always renders a 16px icon so rows stay aligned in every sidebar state. */
function NavIcon({ icon: Icon, className = "text-sidebar-accent" }) {
  const Glyph = Icon || FileText;
  return <Glyph className={`h-4 w-4 shrink-0 ${className}`} aria-hidden="true" />;
}

// Rupee Icon Component – same visual size as w-4 h-4 lucide icons
const RupeeIcon = ({ className = '' }) => {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center text-base font-bold leading-none ${className}`}
      style={{ fontFamily: 'var(--font-sans)' }}
    >
      ₹
    </span>
  );
};

const moduleRow =
  "group grid w-full grid-cols-[1rem_minmax(0,1fr)_0.875rem] items-center gap-x-2.5 px-2.5 py-2 rounded-control transition-colors duration-theme ease-theme min-h-[2.35rem] border-y border-y-transparent border-r border-r-transparent border-l-[3px]";
const topLinkBase = `${moduleRow} rail-link flex-none text-sidebar-text hover:bg-sidebar-hover hover:text-sidebar-strong`;
const subLinkBase =
  "group flex w-full flex-none items-center gap-2.5 px-2.5 py-1.5 rounded-control transition-colors duration-theme ease-theme border-y border-y-transparent border-r border-r-transparent border-l-[3px] text-sidebar-text hover:bg-sidebar-hover hover:text-sidebar-strong";
const activeClass =
  "bg-sidebar-active text-sidebar-strong border-l-sidebar-accent shadow-nav-active";
const idleBorder = "border-l-transparent";
const topNavClass = ({ isActive }) => `${topLinkBase} ${isActive ? activeClass : idleBorder}`;
const subNavClass = ({ isActive }) => `${subLinkBase} ${isActive ? activeClass : idleBorder}`;
const sectionBtnClass = (active) =>
  `${moduleRow} text-sidebar-strong hover:bg-sidebar-hover [&>span]:contents ${
    active ? "bg-sidebar-active border-l-sidebar-accent shadow-nav-active" : idleBorder
  }`;
const subToggleClass = (active) =>
  `grid w-full grid-cols-[1rem_minmax(0,1fr)_0.875rem] items-center gap-x-2.5 px-2.5 py-1.5 rounded-control text-sidebar-strong hover:bg-sidebar-hover transition-colors duration-theme border-y border-y-transparent border-r border-r-transparent border-l-[3px] [&>span]:contents ${
    active ? activeClass : idleBorder
  }`;
const navChevron = "h-3.5 w-3.5 shrink-0 justify-self-end transition-transform duration-theme";

function NavSectionTitle({ children }) {
  return (
    <p className="rail-title grid grid-cols-[1rem_minmax(0,1fr)_0.875rem] items-center gap-x-2.5 px-2.5 pt-3 pb-0.5">
      <span className="col-start-2 type-caption font-semibold text-sidebar-muted">{children}</span>
    </p>
  );
}

const RAIL_MEDIA_QUERY = "(min-width: 1024px)";
const RAIL_ITEM_SELECTOR = ".rail-section, .rail-link";

/**
 * Collapsed-rail hover: anchor the hovered item's flyout beside the rail, level with its icon.
 * Flyouts are `position: fixed` DOM children of the item, so they escape the nav's scroll
 * clipping while hover/focus still counts as being "inside" the item.
 */
const RAIL_FLYOUT_GAP = 6;
const RAIL_CLOSE_DELAY_MS = 180;

function clearRailTimer(el) {
  if (el?._railCloseTimer) {
    clearTimeout(el._railCloseTimer);
    el._railCloseTimer = null;
  }
}

function closeRailItem(el) {
  clearRailTimer(el);
  delete el.dataset.railActive;
  delete el.dataset.railDismissed;
}

function positionRailFlyout(e) {
  const item = e.target?.closest?.(RAIL_ITEM_SELECTOR);
  if (!item) return;
  clearRailTimer(item);
  if (item.dataset.railActive === "1") return;
  const nav = e.currentTarget;
  nav.querySelectorAll('[data-rail-active="1"]').forEach((el) => {
    if (el !== item) closeRailItem(el);
  });
  const anchor = item.classList.contains("rail-section") ? item.firstElementChild || item : item;
  const rect = anchor.getBoundingClientRect();
  const aside = nav.closest("aside");
  const railRight = aside ? aside.getBoundingClientRect().right : rect.right;
  item.style.setProperty("--rail-left", `${railRight + RAIL_FLYOUT_GAP}px`);
  item.style.setProperty("--rail-top", `${rect.top}px`);
  item.style.setProperty("--rail-anchor-h", `${rect.height}px`);
  item.dataset.railActive = "1";
  delete item.dataset.railDismissed;
  const flyout = item.querySelector(":scope > .rail-flyout");
  if (flyout) {
    // Keep tall menus on-screen: lift the panel if it would run past the viewport bottom.
    const maxTop = window.innerHeight - flyout.scrollHeight - 8;
    if (rect.top > maxTop) item.style.setProperty("--rail-top", `${Math.max(8, maxTop)}px`);
  }
}

function releaseRailFlyout(e) {
  const item = e.target?.closest?.(RAIL_ITEM_SELECTOR);
  if (!item || item.contains(e.relatedTarget)) return;
  clearRailTimer(item);
  // Short grace period so the pointer can cross the gap between rail and flyout.
  item._railCloseTimer = setTimeout(() => closeRailItem(item), RAIL_CLOSE_DELAY_MS);
}

/** Hide the flyout once a destination is picked (until the pointer leaves). */
function dismissRailFlyout(e) {
  const link = e.target?.closest?.("a[href]");
  const item = link?.closest?.(RAIL_ITEM_SELECTOR);
  if (!item) return;
  item.dataset.railDismissed = "1";
  link.blur();
}

/** Parse activity route label (`Module · Page`) into app-bar eyebrow + title. */
function workspaceFromModuleLabel(label) {
  const text = String(label || "").trim();
  if (!text) return null;
  const sep = text.indexOf(" · ");
  if (sep !== -1) {
    return {
      eyebrow: text.slice(0, sep),
      title: text.slice(sep + 3),
    };
  }
  const eyebrowByTitle = {
    Billing: "Finance",
    Marketing: "Go-to-market",
    Operations: "Site Operations",
    "Site Operations": "Site Operations",
    "Fleet Management": "Fleet Management",
    Compliance: "Compliance",
    Settings: "System",
    Dashboard: "Overview",
    Procurement: "Procurement",
    Projects: "Projects",
    HR: "HR Site",
    "HR Site": "HR Site",
    IEV: "IEV",
  };
  return {
    eyebrow: eyebrowByTitle[text] || text,
    title: text,
  };
}

/** Compact workspace label for the top app bar (presentation only). */
function resolveWorkspaceContext(pathname) {
  const p = (pathname || "").replace(/\/$/, "") || "/app";
  if (p === "/app" || p.startsWith("/app/dashboard")) {
    return { eyebrow: "Overview", title: "Command centre" };
  }

  const moduleLabel = resolveModule(p);
  if (moduleLabel && !moduleLabel.startsWith("App ·")) {
    const fromRoute = workspaceFromModuleLabel(moduleLabel);
    if (fromRoute) return fromRoute;
  }

  const rules = [
    [/\/app\/hr|\/app\/attendance|\/app\/salary|\/app\/people-management/, "HR Site", "HR & workforce"],
    [/\/app\/ifsp-employee-compliance|\/app\/general-compliance|\/app\/compliance(\/|$)/, "Compliance", "Statutory & registers"],
    [/\/app\/admin\/employee|\/app\/ifsp-employee|\/app\/all-employees/, "IN-House HR/Admin", "Employees & HR"],
    [/\/app\/admin\/salary-admin/, "Admin", "Salary administration"],
    [/\/app\/admin/, "Admin", "Operations"],
    [/\/app\/store-inventory|\/app\/gate-pass/, "Admin", "Store & gate pass"],
    [/\/app\/commercial\/rm-mm-amc-iev/, "R&M", "R&M"],
    [/\/app\/commercial|\/app\/manpower/, "Commercial", "Manpower & training"],
    [/\/app\/marketing/, "Go-to-market", "Marketing"],
    [/\/app\/crm-outreach/, "Internal Utilities", "Mail Outreach"],
    [/\/app\/it-support/, "Internal Utilities", "IT Support"],
    [/\/app\/qa/, "Internal Utilities", "QA"],
    [/\/app\/conference-rooms/, "Internal Utilities", "Conference Rooms"],
    [/\/app\/activity-history/, "Internal Utilities", "Activity history"],
    [/\/app\/maintenance/, "Service", "Maintenance"],
    [/\/app\/projects-billing/, "Projects", "Billing"],
    [/\/app\/billing/, "Finance", "Billing"],
    [/\/app\/fire-tender-vehicle/, "Fleet Management", "Vehicles"],
    [/\/app\/operations/, "Site Operations", "Sites & manpower"],
    [/\/app\/fire-tender-manufacturing|\/app\/fire-tender/, "IEV", "FT Costing"],
    [/\/app\/projects/, "Projects", "Delivery & costing"],
    [/\/app\/procurement/, "Procurement", "Vendors & POs"],
    [/\/app\/finance|\/app\/accounts/, "Finance", "Accounts"],
    [/\/app\/settings|\/app\/user-management|\/app\/all-employees/, "System", "Settings"],
    [/\/app\/api-monitoring/, "System", "API health"],
  ];
  for (const [re, eyebrow, title] of rules) {
    if (re.test(p)) return { eyebrow, title };
  }
  return { eyebrow: "INDUS OS", title: "Workspace" };
}

function formatToolbarDate(d = new Date()) {
  try {
    return d.toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

/** AMC sidebar pages (each gated by its NAV_MODULE_TREE key). */
const AMC_NAV_PATHS = ["/app/amc","/app/amc/customers","/app/amc/contracts","/app/amc/sites","/app/amc/assets","/app/amc/pm-schedule","/app/amc/complaints","/app/amc/visits","/app/amc/technicians","/app/amc/service-reports","/app/amc/alerts","/app/amc/reports","/app/amc/settings"];

const Layout = () => {
  const { user, signOut, accessibleModules, subModulePaths, navVisibleModules, userProfile } = useAuth();
  syncSalaryFiguresHidden(userProfile, user);
  const can = (moduleKey) => Boolean(navVisibleModules?.has(moduleKey));
  const canSub = (subModuleKey) =>
    canSeeSubModule(userProfile, accessibleModules, subModuleKey, {
      ...(user?.user_metadata || {}),
      email: userProfile?.email || user?.email,
    });
  const canOpenPath = (path) => isPathAllowed(path, accessibleModules || new Set(), subModulePaths);
  const ievCostingTabs = getOpenableIevCostingTabs(userProfile, accessibleModules, subModulePaths);
  const enquiryTabs = getOpenableProjectsEnquiryTabs(userProfile, accessibleModules, subModulePaths);
  const contractTabs = getOpenableProjectsContractTabs(userProfile, accessibleModules, subModulePaths);
  const hasFullAdmin = Boolean(accessibleModules?.has("admin"));
  // Sidebar shows a page only when the user holds it; a module only when it has at least one such page.
  const anySub = (keys) => keys.some((key) => canSub(key));
  const canSubPath = (path) => {
    const key = getNavPageKeyForPath(path);
    return key ? canSub(key) : canOpenPath(path);
  };
  // Recruitment opens for the parent key or any granted tab (the route guard already allows those tabs).
  // The link lands on the first tab the user may open, and is shown only when that tab's route opens.
  const hrRecruitmentLanding = getRecruitmentLandingPath(userProfile, accessibleModules, user?.user_metadata);
  const canSeeHrRecruitment =
    canSub("hr.calling-master") ||
    (hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata) && canOpenPath(hrRecruitmentLanding));
  // P&L opens for finance.pl or a Fire / Safety P&L scope key (both open /app/accounts-finance).
  const canSeeFinancePl =
    canSub("finance.pl") ||
    (anySub(["finance.pl.fire", "finance.pl.safety"]) && canOpenPath("/app/accounts-finance"));
  // Probation Reviews: L1 managers with reportees + HR 10935 only (not implied by Admin access).
  const { canAccess: canSeeProbationReviews } = useProbationReviewsAccess();
  const { isConsoleVisible } = useAuditConsole();
  const navigate = useNavigate();
  const location = useLocation();
  const pathname = location.pathname;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("indus-erp-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  // Desktop (lg+) only: collapsed sidebar becomes an icon rail with hover flyouts.
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia(RAIL_MEDIA_QUERY).matches : true
  );
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(RAIL_MEDIA_QUERY);
    const onChange = (e) => setIsDesktop(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  const isRail = sidebarCollapsed && isDesktop;
  const [commandOpen, setCommandOpen] = useState(false);
  const [navFilter, setNavFilter] = useState("");
  const { theme, toggleTheme } = useTheme();
  const [isAccessDenied, setIsAccessDenied] = useState(false);
  const [pendingRequisitionCount, setPendingRequisitionCount] = useState(0);
  const [itSupportOpenCount, setItSupportOpenCount] = useState(0);
  const canSeeActivityLog =
    userProfile?.role === ROLES.SUPER_ADMIN || userProfile?.role === ROLES.SUPER_ADMIN_PRO;
  const workspace = resolveWorkspaceContext(pathname);
  const displayName =
    userProfile?.username || user?.email?.split("@")[0] || user?.email || "User";
  const initials = String(displayName)
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("") || "U";
  const todayLabel = formatToolbarDate();

  const allowedCommands = useMemo(() => {
    return COMMAND_DESTINATIONS.filter((d) =>
      isPathAllowed(d.path, accessibleModules || new Set(), subModulePaths, {
        ...(userProfile || {}),
        email: userProfile?.email || user?.email || "",
      })
    );
  }, [accessibleModules, subModulePaths, userProfile, user?.email]);

  useEffect(() => {
    try {
      localStorage.setItem("indus-erp-sidebar-collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    const onKey = (e) => {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && String(e.key || "").toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Warm all dashboard modules as soon as the shell is up.
  useEffect(() => {
    prefetchAllDashboards();
  }, []);

  // One Projects visit id for overdue reminder: set on entry, clear on leave (not on in-module refresh).
  useEffect(() => {
    if (pathname.startsWith("/app/projects")) beginProjectsVisit();
    else endProjectsVisit();
  }, [pathname]);

  // Warm likely destination chunks on sidebar hover/focus (no behavior change).
  useEffect(() => {
    const onIntent = (e) => {
      const a = e.target?.closest?.("a[href]");
      if (!a) return;
      const href = a.getAttribute("href");
      if (!href || !href.includes("/app")) return;
      prefetchRouteModule(href);
    };
    document.addEventListener("pointerover", onIntent, { passive: true });
    document.addEventListener("focusin", onIntent, { passive: true });
    return () => {
      document.removeEventListener("pointerover", onIntent);
      document.removeEventListener("focusin", onIntent);
    };
  }, []);

  const navFilterNorm = navFilter.trim().toLowerCase();
  const navMatch = (label) => {
    if (!navFilterNorm) return true;
    return String(label || "").toLowerCase().includes(navFilterNorm);
  };

  // Route guard:
  // - For /app/dashboard, if user doesn't have overview, auto-redirect to their module home.
  // - For other deep links, show Access denied (helps debugging and avoids surprise redirects).
  useEffect(() => {
    if (!pathname.startsWith("/app")) return;
    if (!accessibleModules?.size) {
      setIsAccessDenied(false);
      return;
    }
    const allowed = isPathAllowed(pathname, accessibleModules, subModulePaths, {
      ...(userProfile || {}),
      email: userProfile?.email || user?.email || "",
    });
    if (!allowed && pathname === "/app/dashboard") {
      const landing = getLandingPathForUser(userProfile, accessibleModules);
      navigate(landing, { replace: true });
      setIsAccessDenied(false);
      return;
    }
    if (
      !allowed &&
      isRecruitmentIndexPath(pathname) &&
      hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata)
    ) {
      navigate(getRecruitmentLandingPath(userProfile, accessibleModules, user?.user_metadata), {
        replace: true,
      });
      setIsAccessDenied(false);
      return;
    }
    if (
      !allowed &&
      isAdminRecruitmentIndexPath(pathname) &&
      hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata, "admin")
    ) {
      navigate(
        getRecruitmentLandingPath(userProfile, accessibleModules, user?.user_metadata, "admin"),
        { replace: true }
      );
      setIsAccessDenied(false);
      return;
    }
    if (!allowed && pathname.replace(/\/$/, "") === "/app/projects/enquiry") {
      const enquiryTabs = getOpenableProjectsEnquiryTabs(userProfile, accessibleModules, subModulePaths);
      if (enquiryTabs.length) {
        navigate(`/app/projects/enquiry/${enquiryTabs[0]}`, { replace: true });
        setIsAccessDenied(false);
        return;
      }
    }
    if (!allowed && pathname.replace(/\/$/, "") === "/app/projects/po") {
      const contractTabs = getOpenableProjectsContractTabs(userProfile, accessibleModules, subModulePaths);
      if (contractTabs.length) {
        navigate(`/app/projects/po/${contractTabs[0]}`, { replace: true });
        setIsAccessDenied(false);
        return;
      }
    }
    setIsAccessDenied(!allowed);
  }, [pathname, accessibleModules, subModulePaths, navigate, userProfile, user?.email]);

  useEffect(() => {
    const canSeeRecruitmentNav =
      canSub("admin.recruitment") ||
      hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata, "admin");
    if (!canSeeRecruitmentNav) {
      setPendingRequisitionCount(0);
      return undefined;
    }
    let cancelled = false;
    import("../pages/adminOperations/recruitment/recruitmentService")
      .then((m) => m.countPendingApprovals())
      .then((n) => {
        if (!cancelled) setPendingRequisitionCount(n);
      })
      .catch(() => {
        if (!cancelled) setPendingRequisitionCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [userProfile, accessibleModules, user?.user_metadata, pathname]);

  useEffect(() => {
    const showItSupport = Boolean(userProfile) && userProfile.is_active !== false;
    if (!showItSupport) {
      setItSupportOpenCount(0);
      return undefined;
    }
    let cancelled = false;
    let unsubRealtime = () => {};
    let scheduler = { schedule: () => {}, cancel: () => {} };

    const refresh = () => {
      import("../pages/itSupport/itSupportApi")
        .then((m) => m.countOpenTickets())
        .then((n) => {
          if (!cancelled) setItSupportOpenCount(Number(n) || 0);
        })
        .catch(() => {
          if (!cancelled) setItSupportOpenCount(0);
        });
    };

    import("../pages/itSupport/itSupportApi").then((m) => {
      if (cancelled) return;
      scheduler = m.createItSupportRefreshScheduler(refresh, 300);
      refresh();
      unsubRealtime = m.subscribeItSupportRealtime(() => scheduler.schedule(), {
        channelName: "it-support-nav-open-count",
        includeNotifications: false,
      });
    });

    const onChanged = () => refresh();
    const onFocus = () => refresh();
    const onVis = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("it-support-open-count-changed", onChanged);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    // Slow fallback only — primary updates are realtime + local events.
    const interval = window.setInterval(refresh, 120_000);
    return () => {
      cancelled = true;
      scheduler.cancel();
      unsubRealtime();
      window.removeEventListener("it-support-open-count-changed", onChanged);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
      window.clearInterval(interval);
    };
  }, [userProfile, userProfile?.is_active, pathname]);

  const [projectsOpen, setProjectsOpen] = useState(false);
  const [contractMgmtOpen, setContractMgmtOpen] = useState(false);
  const [hrAdminOpen, setHrAdminOpen] = useState(false);
  const [hrPayrollOpen, setHrPayrollOpen] = useState(false);
  const [complianceOpen, setComplianceOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [misScopedOnly, setMisScopedOnly] = useState(false);
  useEffect(() => {
    if (!user?.id || canAccessSalaryAdmin(userProfile, user)) {
      setMisScopedOnly(false);
      return undefined;
    }
    let cancelled = false;
    fetchMyMisAccess().then((a) => {
      if (!cancelled) setMisScopedOnly(!a.full && a.scopes.length > 0);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, userProfile?.email]);
  const [commercialMtOpen, setCommercialMtOpen] = useState(false);
  const [commercialRmOpen, setCommercialRmOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [procurementOpen, setProcurementOpen] = useState(false);
  const [ftCostingOpen, setFtCostingOpen] = useState(false);
  const [amcOpen, setAmcOpen] = useState(false);
  const [financeOpen, setFinanceOpen] = useState(false);
  const [marketingOpen, setMarketingOpen] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [adminStoreOpen, setAdminStoreOpen] = useState(false);
  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const [adminMiscOpen, setAdminMiscOpen] = useState(false);
  const [manpowerOperationsOpen, setManpowerOperationsOpen] = useState(false);
  const [manpowerConfigOpen, setManpowerConfigOpen] = useState(false);

  // Auto-expand Admin when user has partial sub-module access only
  useEffect(() => {
    if (!userProfile?.allowed_sub_modules?.length) return;
    const partialAdmin = userProfile.allowed_sub_modules.some((k) => String(k).startsWith("admin."));
    if (partialAdmin && can("admin")) {
      setAdminOpen(true);
    }
  }, [userProfile?.allowed_sub_modules, accessibleModules, navVisibleModules]);

  // Keep expandable section open when current path is under that section
  useEffect(() => {
    if (pathname.startsWith("/app/hr") || pathname.startsWith("/app/attendance") || pathname.startsWith("/app/salary") || pathname.startsWith("/app/people-management") || pathname.startsWith("/app/hr/payroll/salary")) setHrAdminOpen(true);
    if (pathname.startsWith("/app/hr/payroll")) setHrPayrollOpen(true);
    if (pathname.startsWith("/app/ifsp-employee-compliance") || pathname.startsWith("/app/general-compliance") || pathname === "/app/compliance" || pathname.startsWith("/app/compliance/")) setComplianceOpen(true);
    if (pathname.startsWith("/app/ifsp-employee") || pathname.startsWith("/app/store-inventory") || pathname.startsWith("/app/gate-pass") || pathname.startsWith("/app/admin")) setAdminOpen(true);
    if (pathname.startsWith("/app/marketing")) setMarketingOpen(true);
    if (pathname.startsWith("/app/maintenance")) setMaintenanceOpen(true);
    if (pathname.startsWith("/app/manpower") || pathname.startsWith("/app/commercial/manpower-training")) setCommercialMtOpen(true);
    if (pathname.startsWith("/app/commercial/rm-mm-amc-iev")) setCommercialRmOpen(true);
    if (pathname.startsWith("/app/manpower/configuration")) setManpowerConfigOpen(true);
    if (pathname.startsWith("/app/billing")) setBillingOpen(true);
    if (pathname.startsWith("/app/operations")) {
      setOperationsOpen(true);
      setManpowerOperationsOpen(true);
    }
    if (
      pathname.startsWith("/app/projects/dashboard") ||
      pathname.startsWith("/app/projects/reports") ||
      pathname.startsWith("/app/projects/po") ||
      pathname.startsWith("/app/projects/enquiry") ||
      pathname.startsWith("/app/projects/quotation") ||
      pathname.startsWith("/app/projects-management") ||
      pathname.startsWith("/app/projects-billing") ||
      pathname.startsWith("/app/projects-po-at-glance")
    ) {
      setProjectsOpen(true);
    }
    if (pathname.startsWith("/app/projects/po")) setContractMgmtOpen(true);
    if (pathname.startsWith("/app/fire-tender") || pathname.startsWith("/app/fire-tender-manufacturing")) {
      setFtCostingOpen(true);
    }
    if (pathname.startsWith("/app/amc")) setAmcOpen(true);
    if (pathname.startsWith("/app/accounts-finance")) setFinanceOpen(true);
  }, [pathname]);

  useEffect(() => {
    if (!pathname.startsWith("/app/hr/payroll/salary")) return;
    const segment = pathname.replace(/\/$/, "").split("/").pop();
    const el = document.getElementById(`hr-salary-nav-${segment}`);
    if (el) el.scrollIntoView({ block: "nearest" });
  }, [pathname]);

  const handleSignOut = async () => {
    await signOut();
    navigate("/");
  };

  const collapseAdminSubmodules = () => {
    setAdminStoreOpen(false);
    setAdminGateOpen(false);
    setAdminMiscOpen(false);
  };

  const [activityLogOpen, setActivityLogOpen] = useState(false);

  if (isAccessDenied) {
    const landing = getLandingPathForUser(userProfile, accessibleModules);
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-surface border border-border rounded-card shadow-card p-6">
          <h1 className="text-lg font-semibold text-ink">Access denied</h1>
          <p className="mt-2 text-sm text-ink-secondary">
            You don&apos;t have permission to open this page.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => navigate(landing)}
              className="erp-btn-primary px-4 py-2 rounded-control"
            >
              Go to Home
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="erp-btn-secondary px-4 py-2 rounded-control"
            >
              Sign out
            </button>
          </div>
          <p className="mt-4 text-xs text-ink-muted break-words font-mono">
            Current URL: <span>{pathname}</span>
          </p>
        </div>
      </div>
    );
  }

  const isSuperAdminTier = userProfile?.role === ROLES.SUPER_ADMIN || userProfile?.role === ROLES.SUPER_ADMIN_PRO;
  const navHas = {
    admin:
      anySub(["admin.dashboard", EMPLOYEE_MASTER_SUBMODULE_KEY, "admin.employee", "admin.salary-admin", "admin.alerts", "admin.reports"]) ||
      canSub("admin.recruitment") ||
      hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata, "admin") ||
      canSeeProbationReviews ||
      canAccessRulesConsole(userProfile, accessibleModules) ||
      canViewPettyCash(userProfile, accessibleModules, { ...(user?.user_metadata || {}), email: userProfile?.email || user?.email }),
    commercialMt: anySub([
      "commercialMt.dashboard",
      "commercialMt.enquiry",
      "commercialMt.internal-quotation",
      "commercialMt.quotation",
      "commercialMt.po-at-glance",
      "commercialMt.configuration",
      "commercialMt.po-entry",
      "commercialMt.contact-log",
      "commercialMt.fire-tender-management",
    ]),
    hr:
      canSeeHrRecruitment ||
      anySub(["hr.dashboard", "hr.salary-management", "hr.site-attendance", "hr.people-management"]),
    operationsManpower: canSub("operations.manpower"),
    operationsFleet: canSub("operations.fleet"),
    projects:
      enquiryTabs.length > 0 ||
      contractTabs.length > 0 ||
      anySub(["projects.dashboard", TASK_ALLOTMENT_SUBMODULE_KEY, "projects.quotation-master", "projects.po-at-glance", "projects.management", "projects.billing", "projects.reports"]),
    maintenance: anySub([
      "maintenance.dashboard",
      "maintenance.enquiry-master",
      "maintenance.quotation",
      "maintenance.follow-up",
      "maintenance.client-master",
      "maintenance.product-catalog",
      "maintenance.purchase-orders",
      "maintenance.mm-po-entry",
      "maintenance.po-at-glance",
      "maintenance.expo-seminar",
      "maintenance.gst",
      "maintenance.mail-template",
      "maintenance.reports",
    ]),
    marketing: MARKETING_NAV_ITEMS.some((item) => canSub(item.subModule)),
    billing: anySub([
      "billing.dashboard",
      "billing.create",
      "billing.add-on",
      "billing.manage",
      "billing.e-invoice",
      "billing.credit-notes",
      "billing.reports",
      "billing.tracking",
      "billing.notifications",
      "billing.tracker",
    ]),
    finance: canSeeFinancePl || anySub(["finance.bank-formats", FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY]),
    compliance: anySub(["compliance.payroll", "compliance.ifspl", "compliance.general"]),
    commercialRm: anySub([
      "commercialRm.dashboard",
      "commercialRm.enquiry",
      "commercialRm.internal-quotation",
      "commercialRm.po-entry",
      "commercialRm.contact-log",
      "commercialRm.po-at-glance",
    ]),
    amc: AMC_NAV_PATHS.some((path) => canSubPath(path)),
    itIsSubscriptions: isSuperAdminTier || (can("itIs") && canSub("itIs.subscriptions")),
    itIsApiHealth: isSuperAdminTier || (can("itIs") && canSub("itIs.api-health")),
    // IT Support module + Raise/My Tickets: every active signed-in user (other tabs stay grant-gated).
    itIsHelpdesk: resolveItSupportAccess(userProfile).hasAny,
  };
  const ievVisible =
    can("fireTender") && (canOpenPath("/app/fire-tender") || ievCostingTabs.length > 0 || canOpenPath("/app/fire-tender-manufacturing"));

  const showOperationsGroup =
    ((can("commercialMt") || can("sales")) && navHas.commercialMt) ||
    (can("hr") && navHas.hr) ||
    (can("operations") && navHas.operationsManpower) ||
    (can("projects") && navHas.projects) ||
    (can("maintenance") && navHas.maintenance) ||
    (can("marketing") && navHas.marketing) ||
    can("procurement") ||
    (can("billing") && navHas.billing) ||
    (can("finance") && navHas.finance) ||
    navHas.compliance ||
    misScopedOnly;
  const showIevGroup =
    ievVisible ||
    ((can("fleet") || can("operations")) && navHas.operationsFleet) ||
    ((can("commercialRm") || can("sales")) && navHas.commercialRm) ||
    (can("amc") && navHas.amc);
  const qaNavVisible =
    can("qa") ||
    (Array.isArray(userProfile?.allowed_sub_modules)
      ? userProfile.allowed_sub_modules.some((k) => String(k).startsWith("qa."))
      : false);
  // Conference Rooms is open to every signed-in user (Rooms & admin stays Super Admin only in-module).
  const conferenceRoomsNavVisible = Boolean(userProfile);

  const showUtilitiesGroup =
    can("indusLms") ||
    can("crmOutreach") ||
    qaNavVisible ||
    conferenceRoomsNavVisible ||
    can("marketing") ||
    can("userManagement") ||
    can("settings") ||
    navHas.itIsSubscriptions ||
    navHas.itIsApiHealth ||
    navHas.itIsHelpdesk ||
    canSeeActivityLog ||
    userProfile?.role === ROLES.SUPER_ADMIN ||
    userProfile?.role === ROLES.SUPER_ADMIN_PRO;

  const sidebarWidthClass = sidebarCollapsed ? "lg:w-sidebar-collapsed w-sidebar" : "w-sidebar";
  const mainOffsetClass = sidebarCollapsed ? "lg:ml-sidebar-collapsed" : "lg:ml-sidebar";

  return (
    <div className="flex min-h-screen bg-canvas">
      {/* Sidebar */}
      <aside
        className={`${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        } lg:translate-x-0 fixed inset-y-0 left-0 z-50 ${sidebarWidthClass} bg-sidebar border-r border-sidebar-border transition-[transform,width] duration-theme-slow ease-theme shadow-[4px_0_24px_rgba(23,29,53,0.12)]`}
      >
        <div className="flex flex-col h-full">
          {/* Logo + Close / expand (collapsed rail: logo → expand icon on hover) */}
          <div className="flex items-center justify-between px-3 py-3.5 border-b border-sidebar-border gap-2 bg-sidebar-elevated/40 min-h-topbar">
            {sidebarCollapsed ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setNavFilter("");
                    setSidebarCollapsed(false);
                  }}
                  className="sidebar-rail-logo-btn group relative hidden lg:inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full mx-auto text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-accent/40"
                  aria-label="Expand sidebar"
                  title="Expand sidebar"
                >
                  <img
                    src={INDUS_LOGO_SRC}
                    alt=""
                    className="pointer-events-none absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-1/2 object-contain rounded-full ring-2 ring-sidebar-accent/40 bg-sidebar-elevated transition-opacity duration-200 ease-theme opacity-100 group-hover:opacity-0 group-focus-visible:opacity-0"
                    width={36}
                    height={36}
                  />
                  <PanelLeft
                    className="pointer-events-none absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 transition-opacity duration-200 ease-theme opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                    aria-hidden
                  />
                </button>
                <div className="flex min-w-0 flex-1 items-center gap-2.5 lg:hidden">
                  <img
                    src={INDUS_LOGO_SRC}
                    alt=""
                    className="h-9 w-9 object-contain shrink-0 rounded-full ring-2 ring-sidebar-accent/40 bg-sidebar-elevated"
                    width={36}
                    height={36}
                  />
                  <h1 className="type-card-title text-sidebar-strong type-truncate">INDUS OS</h1>
                </div>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="lg:hidden p-1 rounded-control hover:bg-sidebar-hover text-sidebar-muted"
                  aria-label="Close menu"
                >
                  ×
                </button>
              </>
            ) : (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <img
                    src={INDUS_LOGO_SRC}
                    alt=""
                    className="h-9 w-9 object-contain shrink-0 rounded-full ring-2 ring-sidebar-accent/40 bg-sidebar-elevated"
                    width={36}
                    height={36}
                  />
                  <div className="min-w-0">
                    <h1 className="type-card-title text-sidebar-strong type-truncate tracking-tight">INDUS OS</h1>
                    <p className="type-mono-micro text-sidebar-muted type-truncate">Enterprise ERP</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setNavFilter("");
                    setSidebarCollapsed(true);
                  }}
                  className="hidden lg:inline-flex p-1.5 rounded-control text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-strong border border-transparent"
                  aria-label="Collapse sidebar"
                  title="Collapse sidebar"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="lg:hidden p-1 rounded-control hover:bg-sidebar-hover text-sidebar-muted"
                  aria-label="Close menu"
                >
                  ×
                </button>
              </>
            )}
          </div>

          {!sidebarCollapsed ? (
            <div className="px-3 pt-3">
              <div className="relative">
                <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-sidebar-muted pointer-events-none" />
                <input
                  type="search"
                  value={navFilter}
                  onChange={(e) => setNavFilter(e.target.value)}
                  placeholder="Filter menu…"
                  className="w-full h-9 pl-8 pr-2 rounded-control border border-sidebar-border bg-sidebar-elevated text-sidebar-strong type-meta placeholder:text-sidebar-muted focus:outline-none focus:ring-2 focus:ring-sidebar-accent/40"
                  aria-label="Filter navigation"
                />
              </div>
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="mt-2 w-full flex items-center justify-between gap-2 h-9 px-2.5 rounded-control border border-sidebar-border bg-sidebar-elevated text-sidebar-muted type-meta hover:bg-sidebar-hover hover:text-sidebar-strong transition-colors duration-theme"
              >
                <span>Jump to page</span>
                <kbd className="type-mono-micro border border-sidebar-border rounded px-1.5 py-0.5 text-sidebar-muted">⌘K</kbd>
              </button>
            </div>
          ) : (
            <div className="hidden lg:flex px-2 pt-3 justify-center">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-control border border-sidebar-border bg-sidebar-elevated text-sidebar-muted hover:bg-sidebar-hover"
                aria-label="Jump to page"
                title="Jump to page (⌘K)"
              >
                <SearchIcon className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Nav Links */}
          <nav
            className={`erp-sidebar-nav flex-1 p-3 space-y-1.5 overflow-y-auto ${sidebarCollapsed ? "lg:px-2" : ""}`}
            data-rail={isRail ? "true" : undefined}
            onMouseOver={isRail ? positionRailFlyout : undefined}
            onFocus={isRail ? positionRailFlyout : undefined}
            onMouseOut={isRail ? releaseRailFlyout : undefined}
            onBlur={isRail ? releaseRailFlyout : undefined}
            onClick={isRail ? dismissRailFlyout : undefined}
          >
            {navFilterNorm ? (
              <div className="space-y-0.5">
                <p className="px-2 pb-1 type-mono-micro text-sidebar-muted">Matching pages</p>
                {allowedCommands.filter((d) => navMatch(`${d.label} ${d.group} ${d.keywords}`)).length === 0 ? (
                  <p className="px-2 py-4 type-meta text-sidebar-muted">No matches</p>
                ) : (
                  allowedCommands
                    .filter((d) => navMatch(`${d.label} ${d.group} ${d.keywords}`))
                    .map((d) => (
                      <NavLink
                        key={d.path}
                        to={d.path}
                        className={subNavClass}
                        onClick={() => setSidebarOpen(false)}
                      >
                        {d.group === "Finance" ? (
                          <RupeeIcon className="w-4 h-4 shrink-0 text-sidebar-accent" />
                        ) : (
                          <NavIcon icon={NAV_GROUP_ICONS[d.group]} />
                        )}
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">{d.label}</span>
                      </NavLink>
                    ))
                )}
              </div>
            ) : null}
            {!navFilterNorm && can("overview") && (
              <NavLink to="/app/dashboard" className={topNavClass} title="Main Dashboard">
                <BarChart3 className="w-4 h-4 shrink-0" />
                <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Main Dashboard</span>
              </NavLink>
            )}
            {!navFilterNorm && (
            <div className="space-y-1.5">
            {/* IN-House HR/Admin */}
            {(can("admin") || canAccessSalaryAdmin(userProfile, user) || canSeeProbationReviews) && navHas.admin && (
            <div className="rail-section">
              <button
                onClick={() => {
                  if (!adminOpen) collapseAdminSubmodules();
                  setAdminOpen(!adminOpen);
                }}
                className={sectionBtnClass(
                  pathname.startsWith("/app/ifsp-employee") ||
                    pathname.startsWith("/app/store-inventory") ||
                    pathname.startsWith("/app/gate-pass") ||
                    pathname.startsWith("/app/admin")
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Cog className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">IN-House HR/Admin</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    adminOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(adminOpen || isRail) && (
                <div data-title="IN-House HR/Admin" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("admin.dashboard") && (
                  <NavLink to="admin/dashboard" className={subNavClass}>
                    <LayoutDashboard className="h-4 w-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Dashboard</span>
                  </NavLink>
                  )}

                  {(canSub("admin.recruitment") ||
                    hasAnyRecruitmentTabAccess(userProfile, accessibleModules, user?.user_metadata, "admin")) && (
                  <NavLink
                    to={getRecruitmentLandingPath(userProfile, accessibleModules, user?.user_metadata, "admin").replace(
                      /^\/app\//,
                      ""
                    )}
                    className={() =>
                      subNavClass({
                        isActive: pathname.startsWith("/app/admin/recruitment"),
                      })
                    }
                  >
                    <PhoneCall className="h-4 w-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Recruitment</span>
                    {pendingRequisitionCount > 0 ? (
                      <span className="ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                        {pendingRequisitionCount > 99 ? "99+" : pendingRequisitionCount}
                      </span>
                    ) : null}
                  </NavLink>
                  )}

                  {canSub(EMPLOYEE_MASTER_SUBMODULE_KEY) && (
                      <NavLink to="admin/employee/master" className={subNavClass}>
                        <Users className="h-4 w-4 shrink-0 text-sidebar-accent" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Employee Master</span>
                      </NavLink>
                  )}

                  {canSub("admin.employee") &&
                    ADMIN_EMPLOYEE_SIDEBAR_PAGES.map((item) => (
                      <NavLink
                        key={item.value}
                        to={String(item.path || "").replace(/^\/app\//, "")}
                        className={subNavClass}
                      >
                        <NavIcon icon={ADMIN_EMPLOYEE_NAV_ICONS[item.value]} />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">{item.label}</span>
                      </NavLink>
                    ))}

                  {canSeeProbationReviews && (
                  <NavLink to="admin/probation-reviews" className={subNavClass}>
                    <UserCheck className="h-4 w-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Probation Reviews</span>
                  </NavLink>
                  )}

                  {canSub("admin.salary-admin") && (
                  <NavLink
                    to="admin/salary-admin/dashboard"
                    className={() =>
                      `${subLinkBase} ${
                        pathname.startsWith("/app/admin/salary-admin")
                          ? activeClass
                          : "border-l-transparent text-sidebar-strong"
                      }`
                    }
                  >
                    <Wallet className="h-4 w-4 shrink-0 text-ink-muted" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Salary Admin</span>
                  </NavLink>
                  )}

                  {canAccessRulesConsole(userProfile, accessibleModules) && (
                  <NavLink to="admin/rules-console" className={subNavClass}>
                    <SlidersHorizontal className="h-4 w-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Rules Console</span>
                  </NavLink>
                  )}

                  {canViewPettyCash(userProfile, accessibleModules, { ...(user?.user_metadata || {}), email: userProfile?.email || user?.email }) && (
                  <NavLink to="admin/petty-cash/dashboard" className={() =>
                      `${subLinkBase} ${
                        pathname.startsWith("/app/admin/petty-cash")
                          ? activeClass
                          : "border-l-transparent text-sidebar-strong"
                      }`
                    }>
                    <PiggyBank className="h-4 w-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Petty Cash</span>
                  </NavLink>
                  )}

                  {/* NAV_HIDDEN (Aug 2026): Store & Issue Control */}
                  {false && canSub("admin.store") && (
                  <>
                  <button
                    type="button"
                    onClick={() => setAdminStoreOpen(!adminStoreOpen)}
                    className="flex items-start justify-between w-full p-1.5 rounded-md hover:bg-sidebar-hover text-sidebar-strong transition-colors"
                  >
                    <span className="flex items-start space-x-2">
                      <Package className="w-4 h-4 shrink-0 text-sidebar-accent" />
                      <span className="text-xs font-medium text-left leading-tight">Store & Issue Control</span>
                    </span>
                    <ChevronDown className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${adminStoreOpen ? "rotate-180" : ""}`} />
                  </button>
                  {adminStoreOpen && (
                    <div className="space-y-0.5">
                      <NavLink to="admin/store/item-master" className={subNavClass}><Package className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Item Master</span></NavLink>
                      <NavLink to="admin/store/store-master" className={subNavClass}><Home className="w-4 h-4 shrink-0 text-ink-muted" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Store Master</span></NavLink>
                      <NavLink to="admin/store/site-stock" className={subNavClass}><MapPin className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Site Stock</span></NavLink>
                      <NavLink to="admin/store/issue-entry" className={subNavClass}><FileText className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Issue Entry</span></NavLink>
                      <NavLink to="admin/store/return-entry" className={subNavClass}><Receipt className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Return Entry</span></NavLink>
                      <NavLink to="admin/store/transfer-transit" className={subNavClass}><Truck className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Transfer / Transit</span></NavLink>
                      <NavLink to="admin/store/requirement-planner" className={subNavClass}><Calculator className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Requirement Planner</span></NavLink>
                      <NavLink to="admin/store/reconciliation" className={subNavClass}><CheckCircle className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Reconciliation</span></NavLink>
                    </div>
                  )}
                  </>
                  )}

                  {/* NAV_HIDDEN (Aug 2026): Gate Pass & Movement Control */}
                  {false && canSub("admin.gate") && (
                  <>
                  <button
                    onClick={() => setAdminGateOpen(!adminGateOpen)}
                    className="flex items-start justify-between w-full p-1.5 rounded-md hover:bg-sidebar-hover text-sidebar-strong transition-colors"
                  >
                    <span className="flex items-start space-x-2">
                      <Shield className="w-4 h-4 shrink-0 text-sidebar-accent" />
                      <span className="text-xs font-medium text-left leading-tight">Gate Pass & Movement Control</span>
                    </span>
                    <ChevronDown className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${adminGateOpen ? "rotate-180" : ""}`} />
                  </button>
                  {adminGateOpen && (
                    <div className="space-y-0.5">
                      <NavLink to="admin/gate/employee-movement" className={subNavClass}><Users className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Employee Movement</span></NavLink>
                      <NavLink to="admin/gate/goods-in-out" className={subNavClass}><Package className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Goods In / Out</span></NavLink>
                      <NavLink to="admin/gate/visitor-guest-passes" className={subNavClass}><User className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Visitor / Guest Passes</span></NavLink>
                      <NavLink to="admin/gate/vehicle-passes" className={subNavClass}><Car className="w-4 h-4 shrink-0 text-sidebar-strong" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Vehicle Passes</span></NavLink>
                      <NavLink to="admin/gate/delivery-courier-post" className={subNavClass}><Truck className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Delivery / Courier / Post</span></NavLink>
                      <NavLink to="admin/gate/security-console" className={subNavClass}><Shield className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Security Console</span></NavLink>
                    </div>
                  )}
                  </>
                  )}

                  {/* NAV_HIDDEN (Aug 2026): Miscellaneous Admin */}
                  {false && canSub("admin.misc") && (
                  <>
                  <button
                    onClick={() => setAdminMiscOpen(!adminMiscOpen)}
                    className="flex items-start justify-between w-full p-1.5 rounded-md hover:bg-sidebar-hover text-sidebar-strong transition-colors"
                  >
                    <span className="flex items-start space-x-2">
                      <Briefcase className="w-4 h-4 shrink-0 text-sidebar-accent" />
                      <span className="text-xs font-medium text-left leading-tight">Miscellaneous Admin</span>
                    </span>
                    <ChevronDown className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${adminMiscOpen ? "rotate-180" : ""}`} />
                  </button>
                  {adminMiscOpen && (
                    <div className="space-y-0.5">
                      <NavLink to="admin/misc/events-coordination" className={subNavClass}><Calendar className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Events Coordination</span></NavLink>
                      <NavLink to="admin/misc/tour-travel-details" className={subNavClass}><MapPin className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Tour / Travel Details</span></NavLink>
                      <NavLink to="admin/misc/admin-tasks-other-requests" className={subNavClass}><ClipboardCheck className="w-4 h-4 shrink-0 text-sidebar-accent" /><span className="type-meta type-truncate min-w-0 flex-1 text-left">Admin Tasks / Other Requests</span></NavLink>
                    </div>
                  )}
                  </>
                  )}

                  {canSub("admin.alerts") && (
                  <NavLink to="admin/alerts-notifications" className={subNavClass}>
                    <Bell className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Alerts & Notifications</span>
                  </NavLink>
                  )}
                  {canSub("admin.reports") && (
                  <NavLink to="admin/reports-analytics" className={subNavClass}>
                    <BarChart3 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Reports & Analytics</span>
                  </NavLink>
                  )}
                  {/* NAV_HIDDEN: Settings / Masters */}
                  {false && canSub("admin.settings") && (
                  <NavLink to="admin/settings-masters" className={subNavClass}>
                    <Settings className="w-4 h-4 shrink-0 text-sidebar-strong" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Settings / Masters</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {showOperationsGroup && <NavSectionTitle>Operations</NavSectionTitle>}

            {/* Commercial */}
            {(can("commercialMt") || can("sales")) && navHas.commercialMt && (
            <div className="rail-section">
              <button
                type="button"
                onClick={() => setCommercialMtOpen(!commercialMtOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/commercial/manpower-training"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Briefcase className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Commercial</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${commercialMtOpen ? "rotate-180" : ""}`}
                />
              </button>

              {(commercialMtOpen || isRail) && (
                <div data-title="Commercial" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("commercialMt.dashboard") && (
                  <NavLink to="/app/commercial/manpower-training/dashboard" className={subNavClass}>
                    <LayoutDashboard className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Dashboard</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.enquiry") && (
                  <NavLink to="/app/manpower" end className={subNavClass}>
                    <Users className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Enquiry</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.internal-quotation") && (
                  <NavLink to="/app/manpower/internal-quotation" className={subNavClass}>
                    <Calculator className="w-4 h-4 shrink-0 text-green-700" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Internal Quotation</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.quotation") && (
                  <NavLink to="/app/manpower/quotation" className={subNavClass}>
                    <ReceiptIcon className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Quotation</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.po-at-glance") && (
                  <NavLink to="/app/commercial/manpower-training/po-at-glance" className={subNavClass}>
                    <ClipboardList className="w-4 h-4 shrink-0 text-rose-600" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO At Glance</span>
                  </NavLink>
                  )}

                  {canSub("commercialMt.configuration") && (
                  <>
                  <button
                    type="button"
                    onClick={() => setManpowerConfigOpen((v) => !v)}
                    className={subToggleClass(pathname.startsWith("/app/manpower/configuration"))}
                    aria-expanded={manpowerConfigOpen}
                  >
                    <span className="flex items-center gap-2.5 min-w-0 flex-1">
                      <Cog className="w-4 h-4 shrink-0 text-blue-700" />
                      <span className="type-meta type-truncate min-w-0 text-left">Manpower Configuration</span>
                    </span>
                    <ChevronDown className={`${navChevron} ${manpowerConfigOpen ? "rotate-180" : ""}`} />
                  </button>
                  {manpowerConfigOpen && (
                    <div className="space-y-0.5">
                      <NavLink to="/app/manpower/configuration/roles" className={subNavClass}>
                        <Users className="w-4 h-4 shrink-0 text-sidebar-accent" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Roles</span>
                      </NavLink>
                      <NavLink to="/app/manpower/configuration/price-master" className={subNavClass}>
                        <RupeeIcon className="w-4 h-4 shrink-0 text-sidebar-accent" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Price Master</span>
                      </NavLink>
                      <NavLink to="/app/manpower/configuration/mail-template" className={subNavClass}>
                        <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Mail Template</span>
                      </NavLink>
                      <NavLink to="/app/manpower/configuration/employee-type" className={subNavClass}>
                        <UserCheck className="w-4 h-4 shrink-0 text-amber-700" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Employee Type</span>
                      </NavLink>
                      <NavLink to="/app/manpower/configuration/departments" className={subNavClass}>
                        <FolderOpen className="w-4 h-4 shrink-0 text-sidebar-strong" />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">Departments</span>
                      </NavLink>
                    </div>
                  )}
                  </>
                  )}
                  {canSub("commercialMt.po-entry") && (
                  <NavLink to="/app/commercial/manpower-training/po-entry" className={subNavClass}>
                    <FileCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Contract Management</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.contact-log") && (
                  <NavLink to="/app/commercial/manpower-training/contact-log" className={subNavClass}>
                    <ClipboardCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Contact Log</span>
                  </NavLink>
                  )}
                  {canSub("commercialMt.fire-tender-management") && (
                  <NavLink to="/app/commercial/manpower-training/fire-tender-management" className={subNavClass}>
                    <Truck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Fire Tender Management</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* HR */}
            {can("hr") && navHas.hr && (
            <div className="rail-section">
              <button
                onClick={() => setHrAdminOpen(!hrAdminOpen)}
                className={sectionBtnClass(
                  pathname.startsWith("/app/hr") ||
                    pathname.startsWith("/app/attendance") ||
                    pathname.startsWith("/app/salary") ||
                    pathname.startsWith("/app/people-management") ||
                    pathname.startsWith("/app/hr/payroll/salary")
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <UserCheck className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">HR Site</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    hrAdminOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(hrAdminOpen || isRail) && (
                <div data-title="HR Site" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2 max-h-[min(70vh,40rem)] overflow-y-auto pr-1">
                  {canSub("hr.dashboard") && (
                  <NavLink
                    to="hr/dashboard"
                    className={() => subNavClass({ isActive: pathname === "/app/hr/dashboard" })}
                  >
                    <LayoutDashboard className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Dashboard</span>
                  </NavLink>
                  )}
                  {canSeeHrRecruitment && (
                  <NavLink
                    to={hrRecruitmentLanding}
                    className={() => subNavClass({ isActive: pathname.startsWith("/app/hr/calling-master") })}
                  >
                    <UserPlus className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Recruitment</span>
                  </NavLink>
                  )}
                  {canSub("hr.salary-management") && (
                  <>
                    <button
                      type="button"
                      onClick={() => setHrPayrollOpen((open) => !open)}
                      className={subToggleClass(pathname.startsWith("/app/hr/payroll"))}
                      aria-expanded={hrPayrollOpen}
                    >
                      <span className="flex items-center gap-2.5 min-w-0 flex-1">
                        <Wallet className="w-4 h-4 shrink-0 text-sidebar-accent" />
                        <span className="type-meta type-truncate min-w-0 text-left">Payroll</span>
                      </span>
                      <ChevronDown className={`${navChevron} ${hrPayrollOpen ? "rotate-180" : ""}`} />
                    </button>
                    {hrPayrollOpen && (
                      <div className="ml-2 space-y-0.5 border-l border-sidebar-border pl-2">
                        {SALARY_SUB_NAV.map((item) => {
                          const Icon = SALARY_NAV_ICONS[item.icon];
                          const active = salaryNavIsActive(item, location);
                          return (
                            <div key={item.to}>
                              {item.group ? (
                                <div className="px-2.5 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-sidebar-muted">
                                  {item.group}
                                </div>
                              ) : null}
                              <NavLink
                                id={`hr-salary-nav-${item.to}`}
                                to={salaryNavPath(item.to).replace(/^\/app\//, "")}
                                className={() => subNavClass({ isActive: active })}
                              >
                                <NavIcon icon={Icon} />
                                <span className="type-meta min-w-0 flex-1 text-left leading-snug">{item.label}</span>
                              </NavLink>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                  )}
                  {canSub("hr.site-attendance") && (
                  <NavLink
                    to="hr/site-attendance"
                    className={() =>
                      subNavClass({
                        isActive: pathname.startsWith("/app/hr/site-attendance"),
                      })
                    }
                  >
                    <Building2 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Site Attendance</span>
                  </NavLink>
                  )}
                  {canSub("hr.people-management") && (
                  <NavLink to="people-management" className={subNavClass}>
                    <UserPlus className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">People Management</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Site Operations */}
            {can("operations") && navHas.operationsManpower && (
            <div className="rail-section">
              <button
                onClick={() => setOperationsOpen(!operationsOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/operations"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <HardHat className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Site Operations</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    operationsOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(operationsOpen || isRail) && (
                <div data-title="Site Operations" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  <div className="flex w-full items-center">
                    <NavLink
                      to="operations"
                      end
                      className={({ isActive }) =>
                        `${subLinkBase} min-w-0 flex-1 ${isActive && pathname === "/app/operations" ? activeClass : pathname.startsWith("/app/operations") ? activeClass : "border-l-transparent text-sidebar-strong"}`
                      }
                      onClick={() => setManpowerOperationsOpen(true)}
                    >
                      <Users className="w-4 h-4 shrink-0 text-sidebar-accent" />
                      <span className="type-meta type-truncate min-w-0 flex-1 text-left">Manpower Operations</span>
                    </NavLink>
                    <button
                      type="button"
                      onClick={() => setManpowerOperationsOpen(!manpowerOperationsOpen)}
                      className="flex items-center px-1.5 rounded-md hover:bg-sidebar-hover shrink-0 self-stretch"
                      aria-expanded={manpowerOperationsOpen}
                      aria-label="Toggle manpower operations menu"
                    >
                      <ChevronDown
                        className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                          manpowerOperationsOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                  </div>

                  {manpowerOperationsOpen && (
                    <div className="space-y-0.5 ml-2 border-l border-sidebar-border pl-2 max-h-[min(60vh,24rem)] overflow-y-auto">
                      {OPERATIONS_NAV.map((entry) =>
                        entry.section ? (
                          <div key={entry.section}>
                            <p className="px-2.5 pt-2 pb-0.5 type-mono-micro text-sidebar-muted type-truncate">
                              {entry.section}
                            </p>
                            {entry.items.map((item) => {
                              const Icon = item.icon;
                              return (
                                <NavLink
                                  key={item.id}
                                  to={operationsNavHref(item.path)}
                                  end={!item.path}
                                  className={() => subNavClass({ isActive: operationsNavIsActive(item, pathname) })}
                                >
                                  <NavIcon icon={Icon} />
                                  <span className="type-meta type-truncate min-w-0 flex-1 text-left">{item.label}</span>
                                </NavLink>
                              );
                            })}
                          </div>
                        ) : (
                          <NavLink
                            key={entry.id}
                            to={operationsNavHref(entry.path)}
                            end={!entry.path}
                            className={() => subNavClass({ isActive: operationsNavIsActive(entry, pathname) })}
                          >
                            <NavIcon icon={entry.icon} />
                            <span className="type-meta type-truncate min-w-0 flex-1 text-left">{entry.label}</span>
                          </NavLink>
                        )
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Projects */}
            {can("projects") && navHas.projects && (
            <div className="rail-section">
              <button
                onClick={() => setProjectsOpen(!projectsOpen)}
                className={sectionBtnClass(
                  pathname.startsWith("/app/projects/dashboard") ||
                    pathname.startsWith("/app/projects/reports") ||
                    pathname.startsWith("/app/projects/po") ||
                    pathname.startsWith("/app/projects/enquiry") ||
                    pathname.startsWith("/app/projects/quotation") ||
                    pathname.startsWith("/app/projects-management") ||
                    pathname.startsWith("/app/projects-billing") ||
                    pathname.startsWith("/app/projects-po-at-glance")
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <FolderKanban className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Projects</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    projectsOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(projectsOpen || isRail) && (
                <div data-title="Projects" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("projects.dashboard") && (
                  <NavLink to="projects/dashboard" end className={subNavClass}>
                    <LayoutDashboard className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Project Dashboard</span>
                  </NavLink>
                  )}
                  {(canSub("projects.dashboard") || canSub(TASK_ALLOTMENT_SUBMODULE_KEY)) && (
                  <NavLink to="projects/dashboard/task-allotment" className={subNavClass}>
                    <FileSignature className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Task Allotment</span>
                  </NavLink>
                  )}
                  {enquiryTabs.length > 0 && (
                  <NavLink
                    to={enquiryTabs.length ? `projects/enquiry/${enquiryTabs[0]}` : "projects/enquiry"}
                    className={() => subNavClass({ isActive: pathname.startsWith("/app/projects/enquiry") })}
                  >
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Enquiry Master</span>
                  </NavLink>
                  )}
                  {canSub("projects.quotation-master") && (
                  <NavLink to="projects/quotation" className={subNavClass}>
                    <ClipboardList className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Quotation Master</span>
                  </NavLink>
                  )}
                  {canSub("projects.po-at-glance") && (
                  <NavLink to="/app/projects-po-at-glance" end className={subNavClass}>
                    <ClipboardList className="w-4 h-4 shrink-0 text-rose-600" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO at Glance</span>
                  </NavLink>
                  )}
                  {contractTabs.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setContractMgmtOpen(!contractMgmtOpen)}
                        className={subToggleClass(pathname.startsWith("/app/projects/po"))}
                        aria-expanded={contractMgmtOpen}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <FileCheck className="h-4 w-4 shrink-0 text-sidebar-accent" />
                          <span className="type-meta type-truncate min-w-0 text-left">Contract Management</span>
                        </span>
                        <ChevronDown className={`${navChevron} ${contractMgmtOpen ? "rotate-180" : ""}`} />
                      </button>
                      {contractMgmtOpen && (
                        <div className="ml-4 mt-0.5 space-y-0.5 border-l border-sidebar-border pl-2">
                          {contractTabs.includes("po-wo-sub-coordinator") && (
                            <NavLink to="projects/po/po-wo-sub-coordinator" className={subNavClass}>
                              <NavIcon icon={Send} />
                              <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO/WO to Sub-Coordinator</span>
                            </NavLink>
                          )}
                          {contractTabs.includes("budget") && (
                            <NavLink to="projects/po/budget" className={subNavClass}>
                              <NavIcon icon={PiggyBank} />
                              <span className="type-meta type-truncate min-w-0 flex-1 text-left">Budget</span>
                            </NavLink>
                          )}
                          {contractTabs.includes("expense") && (
                            <NavLink to="projects/po/expense" className={subNavClass}>
                              <NavIcon icon={Receipt} />
                              <span className="type-meta type-truncate min-w-0 flex-1 text-left">Expense</span>
                            </NavLink>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {canSub("projects.management") && (
                  <NavLink to="projects-management" className={subNavClass}>
                    <FolderOpen className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Management / Planning</span>
                  </NavLink>
                  )}
                  {canSub("projects.billing") && (
                  <NavLink to="/app/projects-billing" end className={subNavClass}>
                    <Receipt className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate">Billing</span>
                  </NavLink>
                  )}
                  {canSub("projects.reports") && (
                  <NavLink to="projects/reports" className={subNavClass}>
                    <FileSpreadsheet className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Project Reports</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Maintenance */}
            {can("maintenance") && navHas.maintenance && (
            <div className="rail-section">
              <button
                onClick={() => setMaintenanceOpen(!maintenanceOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/maintenance"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Wrench className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Maintenance (M&M)</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    maintenanceOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(maintenanceOpen || isRail) && (
                <div data-title="Maintenance (M&M)" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("maintenance.dashboard") && (
                  <NavLink to="/app/maintenance" end className={subNavClass}>
                    <BarChart3 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Maintenance Dashboard</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.enquiry-master") && (
                  <NavLink to="/app/maintenance/enquiry-master" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Enquiry Master</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.quotation") && (
                  <NavLink to="/app/maintenance/quotation-tracker" className={subNavClass}>
                    <RupeeIcon className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Quotation Tracker</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.follow-up") && (
                  <NavLink to="/app/maintenance/follow-up-planner" className={subNavClass}>
                    <Calendar className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Follow-up Planner</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.client-master") && (
                  <NavLink to="/app/maintenance/client-master" className={subNavClass}>
                    <Users className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Client Master</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.product-catalog") && (
                  <NavLink to="/app/maintenance/product-catalog" className={subNavClass}>
                    <Package className="w-4 h-4 shrink-0 text-yellow-600" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Product Catalog</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.purchase-orders") && (
                  <NavLink to="/app/maintenance/purchase-orders" className={subNavClass}>
                    <ShoppingCart className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Purchase Orders</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.mm-po-entry") && (
                  <NavLink to="/app/maintenance/mm-po-entry" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO Entry</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.po-at-glance") && (
                  <NavLink to="/app/maintenance/po-at-glance" end className={subNavClass}>
                    <ClipboardList className="w-4 h-4 shrink-0 text-rose-600" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO At Glance</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.expo-seminar") && (
                  <NavLink to="/app/maintenance/expo-seminar" className={subNavClass}>
                    <MapPin className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Expo & Seminar</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.gst") && (
                  <NavLink to="/app/maintenance/gst-upload" className={subNavClass}>
                    <Receipt className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">GST Documents</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.mail-template") && (
                  <NavLink to="/app/maintenance/mail-templates" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Maintenance Mail Template</span>
                  </NavLink>
                  )}
                  {canSub("maintenance.reports") && (
                  <NavLink to="/app/maintenance/reports-analytics" className={subNavClass}>
                    <BarChart3 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Reports & Analytics</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Marketing */}
            {can("marketing") && navHas.marketing && (
            <div className="rail-section">
              <button
                onClick={() => setMarketingOpen(!marketingOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/marketing"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <TrendingUp className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Marketing</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    marketingOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(marketingOpen || isRail) && (
                <div data-title="Marketing" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {MARKETING_NAV_ITEMS.map((item) => {
                    if (!canSub(item.subModule)) return null;
                    const Icon = item.icon;
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        end={Boolean(item.end)}
                        className={subNavClass}
                      >
                        {item.useRupee ? (
                          <RupeeIcon className={`w-4 h-4 ${item.iconClass}`} />
                        ) : (
                          <NavIcon icon={Icon} className={item.iconClass || "text-sidebar-accent"} />
                        )}
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">{item.label}</span>
                      </NavLink>
                    );
                  })}
                </div>
              )}
            </div>
            )}

            {/* Procurement */}
            {can("procurement") && (
            <NavLink to="procurement" className={topNavClass}>
              <ShoppingCart className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Procurement</span>
            </NavLink>
            )}

            {/* Billing */}
            {can("billing") && navHas.billing && (
            <div className="rail-section">
              <button
                onClick={() => setBillingOpen(!billingOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/billing"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <ReceiptIcon className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Billing</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    billingOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
              {(billingOpen || isRail) && (
                <div data-title="Billing" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("billing.dashboard") && (
                  <NavLink to="/app/billing" end className={subNavClass}>
                    <LayoutDashboard className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Billing Dashboard</span>
                  </NavLink>
                  )}
                  {canSub("billing.create") && (
                  <NavLink to="/app/billing/create-invoice" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Create Invoice</span>
                  </NavLink>
                  )}
                  {canSub("billing.add-on") && (
                  <NavLink to="/app/billing/add-on-invoices" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Add-On Invoices</span>
                  </NavLink>
                  )}
                  {canSub("billing.manage") && (
                  <NavLink to="/app/billing/manage-invoices" className={subNavClass}>
                    <FileText className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Manage Invoices</span>
                  </NavLink>
                  )}
                  {canSub("billing.e-invoice") && (
                  <NavLink to="/app/billing/generated-e-invoice" className={subNavClass}>
                    <FileDigit className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Generated E-Invoice</span>
                  </NavLink>
                  )}
                  {canSub("billing.credit-notes") && (
                  <NavLink to="/app/billing/credit-notes" className={subNavClass}>
                    <Receipt className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Credit/Debit Notes</span>
                  </NavLink>
                  )}
                  {canSub("billing.reports") && (
                  <NavLink to="/app/billing/reports" className={subNavClass}>
                    <BarChart3 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Reports</span>
                  </NavLink>
                  )}
                  {canSub("billing.tracking") && (
                  <NavLink to="/app/billing/tracking" className={subNavClass}>
                    <FileCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Tracking</span>
                  </NavLink>
                  )}
                  {canSub("billing.notifications") && (
                  <NavLink to="/app/billing/notifications" className={subNavClass}>
                    <Bell className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Notifications</span>
                  </NavLink>
                  )}
                  {canSub("billing.tracker") && (
                  <NavLink to="/app/billing/tracker" className={subNavClass}>
                    <CalendarDays className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Billing Tracker</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {can("finance") && navHas.finance && (
            <div className="rail-section">
              <button
                type="button"
                onClick={() => setFinanceOpen(!financeOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/accounts-finance"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <RupeeIcon className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Finance</span>
                </span>
                <ChevronDown className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${financeOpen ? "rotate-180" : ""}`} />
              </button>
              {(financeOpen || isRail) && (
                <div data-title="Finance" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSeeFinancePl && (
                  <NavLink to="/app/accounts-finance/reports/site-ledger" className={subNavClass}>
                    <NavIcon icon={FileBarChart} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">P&amp;L</span>
                  </NavLink>
                  )}
                  {/* Frontend-only redesign prototype (mock data); shown to the same users as P&L. */}
                  {canSeeFinancePl && (
                  <NavLink to="/app/accounts-finance/pl-redesign" className={subNavClass}>
                    <NavIcon icon={LayoutGrid} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">P&amp;L (Redesign)</span>
                  </NavLink>
                  )}
                  {canSub("finance.bank-formats") && (
                  <NavLink to="/app/accounts-finance/bank-formats" className={subNavClass}>
                    <NavIcon icon={Landmark} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Bank formats</span>
                  </NavLink>
                  )}
                  {canSub(FINANCE_MASTER_PO_AT_GLANCE_SUBMODULE_KEY) && (
                  <NavLink to="/app/accounts-finance/po-at-glance" className={subNavClass}>
                    <NavIcon icon={ClipboardList} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Master PO At Glance</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Compliance — allowlist, Super Admin / full module, or User Management grant */}
            {navHas.compliance && (
            <div className="rail-section">
              <button
                onClick={() => setComplianceOpen(!complianceOpen)}
                className={sectionBtnClass(
                  pathname.startsWith("/app/ifsp-employee-compliance") ||
                    pathname.startsWith("/app/general-compliance") ||
                    pathname === "/app/compliance" ||
                    pathname.startsWith("/app/compliance/")
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Shield className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Compliance</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${
                    complianceOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {(complianceOpen || isRail) && (
                <div data-title="Compliance" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("compliance.payroll") &&
                    COMPLIANCE_PAYROLL_SIDEBAR_PAGES.map((item) => (
                      <NavLink
                        key={item.value}
                        to={String(item.path || "").replace(/^\/app\//, "")}
                        className={() =>
                          subNavClass({
                            isActive:
                              pathname === item.path ||
                              pathname === `${item.path}/` ||
                              (item.path === "/app/compliance/dashboard" &&
                                (pathname === "/app/compliance" || pathname === "/app/compliance/")) ||
                              (item.path !== "/app/compliance/dashboard" &&
                                pathname.startsWith(item.path)),
                          })
                        }
                      >
                        <NavIcon icon={COMPLIANCE_PAYROLL_NAV_ICONS[item.value]} />
                        <span className="type-meta type-truncate min-w-0 flex-1 text-left">{item.label}</span>
                      </NavLink>
                    ))}
                  {canSub("compliance.ifspl") && (
                  <NavLink to="ifsp-employee-compliance" className={subNavClass}>
                    <CheckCircle className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">IFSPL Employee Compliance</span>
                  </NavLink>
                  )}
                  {canSub("compliance.general") && (
                  <NavLink to="general-compliance" className={subNavClass}>
                    <ClipboardCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">General Compliance</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {misScopedOnly && (
              <NavLink
                to="admin/payroll-mis"
                className={`${moduleRow} rail-link hover:bg-sidebar-hover ${
                  pathname.startsWith("/app/admin/payroll-mis")
                    ? "bg-sidebar-active text-sidebar-strong shadow-nav-active border-l-sidebar-accent"
                    : "border-l-transparent text-sidebar-strong"
                }`}
              >
                <BarChart3 className="w-4 h-4 shrink-0" />
                <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Payroll reports</span>
              </NavLink>
            )}

            {showIevGroup && <NavSectionTitle>IEV</NavSectionTitle>}

            {ievVisible && (
            <div className="rail-section">
              <button
                type="button"
                onClick={() => setFtCostingOpen((open) => !open)}
                className={sectionBtnClass(
                  pathname.startsWith("/app/fire-tender") || pathname.startsWith("/app/fire-tender-manufacturing")
                )}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Calculator className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">FT Costing</span>
                </span>
                <ChevronDown className={`${navChevron} ${ftCostingOpen ? "rotate-180" : ""}`} />
              </button>
              {(ftCostingOpen || isRail) && (
                <div data-title="FT Costing" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canOpenPath("/app/fire-tender") && (
                  <NavLink to="fire-tender" end className={subNavClass}>
                    <BarChart3 className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">IEV Dashboard</span>
                  </NavLink>
                  )}
                  {ievCostingTabs.length > 0 && (
                  <NavLink
                    to={`fire-tender/costing-hub/${ievCostingTabs[0]}`}
                    className={() => {
                      const p = pathname.replace(/\/$/, "");
                      const active =
                        p !== "/app/fire-tender" &&
                        !p.startsWith("/app/fire-tender/configuration") &&
                        !p.startsWith("/app/fire-tender-manufacturing") &&
                        p.startsWith("/app/fire-tender");
                      return subNavClass({ isActive: active });
                    }}
                  >
                    <Calculator className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">IEV Costing</span>
                  </NavLink>
                  )}
                  {canOpenPath("/app/fire-tender-manufacturing") && (
                  <NavLink to="fire-tender-manufacturing" className={subNavClass}>
                    <Factory className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">IEV Manufacturing</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {/* R&M */}
            {(can("commercialRm") || can("sales")) && navHas.commercialRm && (
            <div className="rail-section">
              <button
                type="button"
                onClick={() => setCommercialRmOpen(!commercialRmOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/commercial/rm-mm-amc-iev"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Hammer className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">R&amp;M</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${commercialRmOpen ? "rotate-180" : ""}`}
                />
              </button>

              {(commercialRmOpen || isRail) && (
                <div data-title="R&M" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
                  {canSub("commercialRm.dashboard") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/dashboard" className={subNavClass}>
                    <LayoutDashboard className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Dashboard</span>
                  </NavLink>
                  )}
                  {canSub("commercialRm.enquiry") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/manpower-management" className={subNavClass}>
                    <Users className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Enquiry</span>
                  </NavLink>
                  )}
                  {canSub("commercialRm.internal-quotation") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/internal-quotation" className={subNavClass}>
                    <Calculator className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Internal Quotation</span>
                  </NavLink>
                  )}
                  {canSub("commercialRm.po-entry") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/po-entry" className={subNavClass}>
                    <FileCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO Entry</span>
                  </NavLink>
                  )}
                  {canSub("commercialRm.contact-log") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/contact-log" className={subNavClass}>
                    <ClipboardCheck className="w-4 h-4 shrink-0 text-sidebar-accent" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Contact Log</span>
                  </NavLink>
                  )}
                  {canSub("commercialRm.po-at-glance") && (
                  <NavLink to="/app/commercial/rm-mm-amc-iev/po-at-glance" end className={subNavClass}>
                    <ClipboardList className="w-4 h-4 shrink-0 text-rose-600" />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PO At Glance</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {(can("fleet") || can("operations")) && navHas.operationsFleet && (
            <NavLink to="fire-tender-vehicle-management" className={topNavClass} title="Fleet Management">
              <Car className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Fleet Management</span>
            </NavLink>
            )}

            {/* AMC Management */}
            {can("amc") && navHas.amc && (
            <div className="rail-section">
              <button
                type="button"
                onClick={() => setAmcOpen(!amcOpen)}
                className={sectionBtnClass(pathname.startsWith("/app/amc"))}
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <CalendarCheck className="w-4 h-4 shrink-0" />
                  <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">AMC Management</span>
                </span>
                <ChevronDown className={`w-3.5 h-3.5 shrink-0 transform transition-transform ${amcOpen ? "rotate-180" : ""}`} />
              </button>
              {(amcOpen || isRail) && (
                <div data-title="AMC Management" className="rail-flyout ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2 max-h-64 overflow-y-auto">
                  {canSubPath("/app/amc") && (
                  <NavLink to="/app/amc" end className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS.dashboard} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Dashboard</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/customers") && (
                  <NavLink to="/app/amc/customers" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["customers"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Customers</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/contracts") && (
                  <NavLink to="/app/amc/contracts" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["contracts"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Contracts</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/sites") && (
                  <NavLink to="/app/amc/sites" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["sites"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Covered Sites</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/assets") && (
                  <NavLink to="/app/amc/assets" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["assets"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Covered Assets</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/pm-schedule") && (
                  <NavLink to="/app/amc/pm-schedule" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["pm-schedule"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">PM Schedule</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/complaints") && (
                  <NavLink to="/app/amc/complaints" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["complaints"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Complaint Calls</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/visits") && (
                  <NavLink to="/app/amc/visits" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["visits"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Service Visits</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/technicians") && (
                  <NavLink to="/app/amc/technicians" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["technicians"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Technician Allocation</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/service-reports") && (
                  <NavLink to="/app/amc/service-reports" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["service-reports"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Service Reports</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/alerts") && (
                  <NavLink to="/app/amc/alerts" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["alerts"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Alerts & SLA</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/reports") && (
                  <NavLink to="/app/amc/reports" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["reports"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Reports</span>
                  </NavLink>
                  )}
                  {canSubPath("/app/amc/settings") && (
                  <NavLink to="/app/amc/settings" className={subNavClass}>
                    <NavIcon icon={AMC_NAV_ICONS["settings"]} />
                    <span className="type-meta type-truncate min-w-0 flex-1 text-left">Settings</span>
                  </NavLink>
                  )}
                </div>
              )}
            </div>
            )}

            {showUtilitiesGroup && <NavSectionTitle>Internal Utilities</NavSectionTitle>}

            {can("indusLms") && (
            <NavLink to="indus-lms" className={topNavClass}>
              <BookOpen className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Indus LMS / Training</span>
            </NavLink>
            )}
            <NavLink to="my-learning" className={topNavClass}>
              <GraduationCap className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">My Learning</span>
            </NavLink>

            {(can("crmOutreach") || can("marketing")) && (
            <NavLink to="crm-outreach" className={topNavClass} title="Mail Outreach">
              <Mail className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Mail Outreach</span>
            </NavLink>
            )}

            {navHas.itIsHelpdesk && (
            <NavLink to="it-support" className={topNavClass} title="IT Support">
              <Headphones className="w-4 h-4 shrink-0" />
              <span className="type-body-medium min-w-0 flex-1 text-left flex items-center gap-1.5 overflow-hidden">
                <span className="type-truncate min-w-0">IT Support</span>
                {itSupportOpenCount > 0 ? (
                  <span
                    className="shrink-0 inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
                    aria-label={`${itSupportOpenCount} open tickets`}
                  >
                    {itSupportOpenCount > 99 ? "99+" : itSupportOpenCount}
                  </span>
                ) : null}
              </span>
            </NavLink>
            )}

            {qaNavVisible && (
            <NavLink to="qa" className={topNavClass} title="QA">
              <ClipboardCheck className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">QA</span>
            </NavLink>
            )}

            {conferenceRoomsNavVisible && (
            <NavLink
              to="conference-rooms/dashboard"
              className={() =>
                `${topLinkBase} ${
                  pathname.startsWith("/app/conference-rooms") ? activeClass : idleBorder
                }`
              }
              title="Conference Rooms"
            >
              <Presentation className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Conference Rooms</span>
            </NavLink>
            )}

            {userProfile?.role === ROLES.SUPER_ADMIN && (
            <NavLink to="all-employees" className={topNavClass}>
              <Users className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">All Employees</span>
            </NavLink>
            )}

            {navHas.itIsSubscriptions && (
            <NavLink to="software-subscriptions-reminders" className={topNavClass}>
              <Bell className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Software Subscriptions</span>
            </NavLink>
            )}

            {navHas.itIsApiHealth && (
            <NavLink to="api-health" className={topNavClass}>
              <Activity className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">API Health</span>
            </NavLink>
            )}

            {canSeeActivityLog && (
            <NavLink to="activity-history" className={topNavClass} title="Activity history">
              <Clock className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Activity history</span>
            </NavLink>
            )}

            {can("settings") && (
            <NavLink to="settings" className={topNavClass}>
              <Settings className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">Settings</span>
            </NavLink>
            )}

            {can("userManagement") && (
            <NavLink to="user-management" className={topNavClass} title="User Management">
              <Users className="w-4 h-4 shrink-0" />
              <span className="type-body-medium type-truncate min-w-0 flex-1 text-left">User Management</span>
            </NavLink>
            )}
            </div>
            )}

          </nav>

          {/* Account Info */}
          <div className={`p-3 border-t border-sidebar-border bg-sidebar-elevated/50 ${sidebarCollapsed ? "lg:px-2" : ""}`}>
            {!sidebarCollapsed ? (
              <div className="flex items-center space-x-2 mb-2.5">
                <div className="w-8 h-8 bg-sidebar-accent rounded-full flex items-center justify-center flex-shrink-0">
                  <User className="w-4 h-4 shrink-0 text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="type-body-medium text-sidebar-strong type-truncate">
                    {userProfile?.username || user?.email?.split("@")[0] || user?.email}
                  </p>
                  <p className="type-meta text-sidebar-muted type-truncate">{user?.email}</p>
                </div>
              </div>
            ) : (
              <div className="hidden lg:flex justify-center mb-2" title={displayName}>
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-sidebar-accent text-white type-mono-caption">
                  {initials}
                </span>
              </div>
            )}
            <button
              onClick={handleSignOut}
              className={`w-full flex items-center justify-center space-x-1.5 px-2.5 py-1.5 bg-critical/90 text-white rounded-control hover:bg-critical transition-colors duration-theme type-body-medium ${
                sidebarCollapsed ? "lg:px-0" : ""
              }`}
              title="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
              {!sidebarCollapsed ? <span>Sign Out</span> : <span className="lg:hidden">Sign Out</span>}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className={`flex-1 flex flex-col min-w-0 ${mainOffsetClass} bg-canvas transition-[margin] duration-theme-slow ease-theme`}>
        {/* Compact SaaS app bar — context + actions (not a welcome banner) */}
        <header className="sticky top-0 z-30 shrink-0 border-b border-border/80 backdrop-blur-md" style={{ background: "var(--topbar-bg)" }}>
          <div className="flex items-center justify-between gap-4 px-5 sm:px-8 h-topbar">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden p-2 rounded-control border border-border bg-surface text-ink-muted hover:bg-surface-sunken shrink-0"
                aria-label="Open menu"
              >
                ☰
              </button>
              <div className="min-w-0">
                <Breadcrumbs
                  className="mb-0.5"
                  items={[
                    { label: workspace.eyebrow, path: "/app/dashboard" },
                    { label: workspace.title },
                  ]}
                />
                <p className="type-body-medium text-ink type-truncate leading-tight">
                  {workspace.title}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="hidden md:inline-flex items-center gap-2 rounded-control border border-border bg-surface shadow-sm px-2.5 h-9 type-meta text-ink-muted hover:border-accent-border hover:bg-accent-soft/50 hover:text-ink transition-colors duration-theme min-w-[10rem]"
                aria-label="Open command palette"
              >
                <SearchIcon className="w-3.5 h-3.5 text-accent" />
                <span className="flex-1 text-left">Search…</span>
                <kbd className="type-mono-micro border border-border rounded px-1 py-0.5 bg-surface-sunken/80">⌘K</kbd>
              </button>
              {todayLabel ? (
                <p className="hidden xl:block type-code-meta text-ink-muted tabular-nums pr-1">
                  {todayLabel}
                </p>
              ) : null}
              <div className="hidden sm:block h-6 w-px bg-border shrink-0" aria-hidden />
              <PoApprovalBell />
              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex items-center justify-center h-9 w-9 rounded-control border border-border bg-surface shadow-sm text-ink-muted hover:border-accent-border hover:bg-accent-soft/50 hover:text-accent transition-colors duration-theme"
                aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                title={theme === "dark" ? "Light mode" : "Dark mode"}
              >
                {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
              {canSeeActivityLog ? (
                <button
                  type="button"
                  onClick={() => setActivityLogOpen(true)}
                  className="inline-flex items-center gap-2 rounded-control border border-border bg-surface shadow-sm px-2.5 sm:px-3 h-9 type-body-medium text-ink hover:border-accent-border hover:bg-accent-soft/50 transition-[background-color,border-color] duration-theme"
                  aria-label="Open recent activity log"
                  title="Recent activity (last hour). Open Activity history for the full log."
                >
                  <Clock className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
                  <span className="hidden sm:inline">Activity</span>
                </button>
              ) : null}
              <div
                className="hidden sm:flex items-center gap-2 rounded-control border border-border bg-surface shadow-sm pl-1 pr-2.5 h-9 max-w-[11rem]"
                title={user?.email || displayName}
              >
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-accent text-white type-mono-caption tracking-normal normal-case shrink-0">
                  {initials}
                </span>
                <span className="type-meta text-ink type-truncate">{displayName}</span>
              </div>
            </div>
          </div>
        </header>

        <main
          className={
            pathname.startsWith("/app/hr/payroll/salary")
              ? "erp-app-shell relative flex flex-col flex-1 min-h-0 overflow-hidden p-0"
              : pathname.startsWith("/app/software-subscriptions-reminders")
              ? "erp-app-shell erp-workspace-glow flex-1 overflow-y-auto px-3 py-4 sm:px-4 sm:py-5"
              : pathname === "/app/maintenance" || pathname === "/app/maintenance/"
              ? "erp-app-shell erp-workspace-glow flex-1 overflow-y-auto px-2 py-2 sm:px-3 sm:py-3"
              : "erp-app-shell erp-workspace-glow flex-1 overflow-y-auto px-5 py-5 sm:px-8 sm:py-7"
          }
        >
          <Suspense fallback={<PageLoader delayMs={160} label="Opening…" />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <SessionExpiryBanner />

      {pathname.startsWith("/app/projects") &&
      (enquiryTabs.includes("enquiry-database") ||
        accessibleModules?.has("projects") ||
        canReceiveQuotationStatusNotifications(userProfile, accessibleModules)) ? (
        <div className="fixed bottom-4 right-4 z-[900] flex w-[340px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] flex-col gap-3 overflow-y-auto">
          <Suspense fallback={null}>
            {/* Quotation activity feed — self-gates for Manager/Executive and Projects Department L1 */}
            <QuotationStatusChangePopup />
            {enquiryTabs.includes("enquiry-database") ? (
              <>
                <EnquiryCompletedPopup />
                <EnquiryEditDecisionPopup />
                {/* Overdue: only on Enquiry Master Dashboard, once per Projects visit */}
                {pathname.includes("/projects/enquiry/enquiry-dashboard") ? <EnquiryOverduePopup /> : null}
                <EnquiryDueSoonPopup />
              </>
            ) : null}
          </Suspense>
        </div>
      ) : null}

      {canSeeActivityLog ? (
        <ActivityLogDrawer open={activityLogOpen} onClose={() => setActivityLogOpen(false)} />
      ) : null}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        destinations={allowedCommands}
        onNavigate={(path) => {
          navigate(path);
          setSidebarOpen(false);
        }}
      />
    </div>
  );
};

export default Layout;
