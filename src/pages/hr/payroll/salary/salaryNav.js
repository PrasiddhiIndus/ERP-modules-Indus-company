export const HR_SALARY_BASE = "hr/payroll/salary";
export const HR_SALARY_APP_BASE = `/app/${HR_SALARY_BASE}`;
export const HR_SALARY_DASHBOARD = "dashboard";

/** Absolute /app/... path — use for Link/navigate from nested salary pages. */
export function salaryAppPath(...segments) {
  const tail = segments.filter((segment) => segment != null && segment !== "").join("/");
  return tail ? `${HR_SALARY_APP_BASE}/${tail}` : HR_SALARY_APP_BASE;
}

/** Alias for sidebar NavLink (absolute /app/... paths). */
export function salaryNavPath(...segments) {
  return salaryAppPath(...segments);
}

export function salaryNavHref(itemOrSegment) {
  if (typeof itemOrSegment === "string") return salaryAppPath(itemOrSegment);
  if (itemOrSegment?.to) return salaryAppPath(itemOrSegment.to);
  if (itemOrSegment?.path) {
    return itemOrSegment.path.startsWith("/") ? itemOrSegment.path : `/app/${itemOrSegment.path}`;
  }
  return HR_SALARY_APP_BASE;
}

/** Main header link — Salary Management opens dashboard. */
export const SALARY_NAV = [{ to: HR_SALARY_DASHBOARD, label: "Dashboard" }];

/** Sidebar under Payroll. Same groups and names as the HR payroll page. */
export const SALARY_SUB_NAV = [
  { to: "dashboard", label: "Dashboard", group: "Overview", icon: "dashboard" },
  { to: "process", label: "Process payroll", group: "Payroll", icon: "process" },
  { to: "loans", label: "Loans and advances", icon: "loans" },
  { to: "held", label: "Held salary and history", icon: "held" },
  { to: "employees", label: "Employees", group: "People", icon: "employees" },
  { to: "reports", label: "Reports", group: "Reports and files", icon: "reports" },
  { to: "compliance", label: "Registers and files", icon: "compliance" },
  { to: "setup", label: "Site set-up", group: "Setup", icon: "setup" },
  { to: "formulas", label: "Formula master", icon: "formulas" },
  { to: "masters", label: "Statutory master", icon: "masters" },
];

const DASHBOARD_HINTS = {
  dashboard: "Sites processed, wages paid, and what is still left",
  process: "Attendance, salary sheet, allowances, then lock",
  loans: "Principal, months, and the monthly recovery",
  held: "Sites and people on hold, and salary already paid",
  employees: "Personal details, CTC, and the site they work at",
  reports: "Salary, deductions, overtime, loans, and held salary",
  compliance: "Wage slips, PF, ESIC, and statutory registers",
  setup: "Division, pay cycle, and forms for each site",
  formulas: "Components and how each site calculates them",
  masters: "PF, ESI, professional tax, and labour welfare fund",
};

const DASHBOARD_GROUPS = [
  { title: "Overview", routes: ["dashboard"] },
  { title: "Payroll", routes: ["process", "loans", "held"] },
  { title: "People", routes: ["employees"] },
  { title: "Reports and files", routes: ["reports", "compliance"] },
  { title: "Setup", routes: ["setup", "formulas", "masters"] },
];

const navByRoute = new Map(SALARY_SUB_NAV.map((item) => [item.to, item]));

export const SALARY_DASHBOARD_MODULES = DASHBOARD_GROUPS.map((group) => ({
  title: group.title,
  items: group.routes
    .map((to) => {
      const nav = navByRoute.get(to);
      if (!nav) return null;
      return { id: to, to, label: nav.label, hint: DASHBOARD_HINTS[to] || nav.label };
    })
    .filter(Boolean),
}));

export function salaryNavIsActive(item, location) {
  const base = `/app/${HR_SALARY_BASE}`;
  const path = (location.pathname || location).replace(/\/$/, "");
  const prefixes = Array.isArray(item.matchPrefix) ? item.matchPrefix : [item.matchPrefix || item.to];
  if (prefixes.includes(HR_SALARY_DASHBOARD)) {
    return path === `${base}/${HR_SALARY_DASHBOARD}` || path === base;
  }
  return prefixes.some((prefix) => path === `${base}/${prefix}` || path.startsWith(`${base}/${prefix}/`));
}

export function isSalaryNavActive(item, pathname) {
  return salaryNavIsActive(item, { pathname });
}
