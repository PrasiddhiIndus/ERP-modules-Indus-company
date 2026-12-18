/** Pure helpers for Task Allotment (no I/O). Permission helpers mirror the database rules. */

export function today() {
  const x = new Date();
  x.setHours(0, 0, 0, 0);
  return x;
}
export function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function todayIso() {
  return iso(today());
}
export function parseIso(s) {
  const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export const EMPTY_FILTERS = {
  q: "",
  emp: "", // employee code
  status: "",
  prio: "",
  type: "",
  client: "",
  from: "",
  to: "",
  flag: "", // overdue | due-soon | unack | approval | request | mine
};

export const FLAG_LABEL = {
  mine: "My tasks",
  overdue: "Overdue",
  "due-soon": "Due in 3 days",
  approval: "Awaiting approval",
  request: "Change requests pending",
  unack: "Not acknowledged",
};

const norm = (s) => String(s || "").trim().toLowerCase();

export function isOverdue(t) {
  return t.status !== "Completed" && parseIso(t.tgt) < today();
}
export function overdueDays(t) {
  return isOverdue(t) ? Math.round((today() - parseIso(t.tgt)) / 864e5) : 0;
}
export function daysToTarget(t) {
  return Math.round((parseIso(t.tgt) - today()) / 864e5);
}
export function isDueSoon(t, within = 3) {
  if (t.status === "Completed") return false;
  const d = daysToTarget(t);
  return d >= 0 && d <= within;
}

export function performance(t) {
  if (t.status !== "Completed" || !t.closure) return "";
  const c = parseIso(t.closure);
  const g = parseIso(t.tgt);
  if (c < g) return "Completed before Target";
  if (c > g) return "Miss Target";
  return "Completed on Target";
}

/* ── permissions (UI hints only; the database enforces the same rules) ── */
export const TAB_KEYS = ["dashboard", "register", "employees"];

/**
 * Tabs this user may open. Before migration 20261211200000 the context has no `tabs`,
 * so every tab is open (previous behaviour).
 */
export function tabAccess(ctx) {
  const t = ctx?.tabs;
  if (!t || typeof t !== "object") return { dashboard: true, register: true, employees: true };
  return { dashboard: Boolean(t.dashboard), register: Boolean(t.register), employees: Boolean(t.employees) };
}
/** L1-authorised (may allot, assign, edit, request deletion, decide requests). */
export function isL1(ctx) {
  return Boolean(ctx?.is_l1 ?? ctx?.is_manager);
}
export function canAllot(ctx) {
  return isL1(ctx) && tabAccess(ctx).register;
}
export function isAssignee(t, ctx) {
  const me = norm(ctx?.employee_code);
  return Boolean(me) && t.empCodes.some((c) => norm(c) === me);
}
export function canEdit(t, ctx) {
  return canAllot(ctx) && !t.deletedAt;
}
export function canWork(t, ctx) {
  return tabAccess(ctx).register && !t.deletedAt && (isL1(ctx) || isAssignee(t, ctx));
}
export function canDecide(t, ctx, employees = []) {
  if (!ctx?.can_access || !tabAccess(ctx).register || t.deletedAt) return false;
  if (ctx.is_admin) return true;
  if (isAssignee(t, ctx)) return false;
  if (isL1(ctx) || (ctx.user_id && t.createdBy === ctx.user_id)) return true;
  const me = norm(ctx.employee_code);
  if (!me) return false;
  const byCode = new Map(employees.map((e) => [norm(e.code), e]));
  return t.empCodes.some((c) => norm(byCode.get(norm(c))?.l1Code) === me);
}
/** May approve / reject a change request (never your own, never as an assignee; Admin excepted). */
export function canDecideRequest(req, t, ctx) {
  if (!req || req.status !== "pending" || !canAllot(ctx)) return false;
  if (ctx.is_admin) return true;
  if (ctx.user_id && req.requestedBy === ctx.user_id) return false;
  return !(t && isAssignee(t, ctx));
}
export function canCancelRequest(req, ctx) {
  return Boolean(req && req.status === "pending" && (ctx?.is_admin || (ctx?.user_id && req.requestedBy === ctx.user_id)));
}
/** Creator of this task, or Admin / Super Admin, may archive it without L1 approval. */
export function canDeleteTaskDirectly(t, ctx) {
  if (!t || t.deletedAt || !ctx?.can_access || !tabAccess(ctx).register) return false;
  if (ctx.is_admin) return true;
  return Boolean(ctx.user_id && t.createdBy === ctx.user_id);
}
/** Row / drawer delete action: direct archive, or an L1 deletion request, with no pending request. */
export function canRequestDeletion(t, ctx, pendingRequest = null) {
  return !pendingRequest && (canDeleteTaskDirectly(t, ctx) || canEdit(t, ctx));
}
/**
 * Master Access (Employee Workload Master). From the database when available
 * (task_allotment_can_manage_master, migration 20261211210000); before it, L1 as today.
 */
export function canManageMaster(ctx) {
  if (!ctx?.can_access) return false;
  return typeof ctx.can_manage_master === "boolean" ? ctx.can_manage_master : isL1(ctx);
}
/**
 * Approval queue shown outside the task drawer.
 *   toDecide — change requests and completion approvals this user may approve / reject
 *   mine     — this user's own pending change requests (they may withdraw them)
 * Requests whose task is not in the loaded list (e.g. already archived) are left out.
 */
export function approvalQueue(tasks, ctx, employees = [], requests = []) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const toDecide = [];
  const mine = [];
  requests.forEach((req) => {
    const task = byId.get(req.taskId);
    if (!task || req.status !== "pending") return;
    if (canDecideRequest(req, task, ctx)) toDecide.push({ type: "request", key: `r:${req.id}`, task, request: req, at: req.requestedAt });
    else if (canCancelRequest(req, ctx)) mine.push({ type: "request", key: `r:${req.id}`, task, request: req, at: req.requestedAt });
  });
  const pendingByTask = new Set(requests.filter((r) => r.status === "pending").map((r) => r.taskId));
  tasks.forEach((task) => {
    // A task with a pending change request cannot be completion-decided until it is settled (DB rule).
    if (task.approval === "pending" && !pendingByTask.has(task.id) && canDecide(task, ctx, employees)) {
      toDecide.push({ type: "completion", key: `c:${task.id}`, task, request: null, at: task.updatedAt || null });
    }
  });
  const byTime = (a, b) => String(a.at || "").localeCompare(String(b.at || ""));
  return { toDecide: toDecide.sort(byTime), mine: mine.sort(byTime) };
}
/** Completed tasks change status only through an L1-approved request. */
export function statusNeedsRequest(t) {
  return t.status === "Completed";
}
export function myAckPending(t, ctx) {
  const me = norm(ctx?.employee_code);
  return Boolean(me) && t.assignees.some((a) => norm(a.code) === me && !a.acknowledgedAt);
}

export function applyFilters(tasks, f, ctx, requestsByTask = new Map()) {
  const q = f.q.trim().toLowerCase();
  return tasks.filter((t) => {
    if (f.emp && !t.empCodes.some((c) => norm(c) === norm(f.emp))) return false;
    if (f.status && t.status !== f.status) return false;
    if (f.prio && t.prio !== f.prio) return false;
    if (f.type && t.type !== f.type) return false;
    if (f.client && t.client !== f.client) return false;
    if (f.from && t.tgt < f.from) return false;
    if (f.to && t.tgt > f.to) return false;
    if (f.flag === "overdue" && !isOverdue(t)) return false;
    if (f.flag === "due-soon" && !isDueSoon(t)) return false;
    if (f.flag === "unack" && (t.acknowledged || t.status === "Completed")) return false;
    if (f.flag === "approval" && t.approval !== "pending") return false;
    if (f.flag === "request" && !requestsByTask.has(t.id)) return false;
    if (f.flag === "mine" && !(isAssignee(t, ctx) || (ctx?.user_id && t.createdBy === ctx.user_id))) return false;
    if (q) {
      const hay = `${t.letterNo} ${t.client} ${t.site} ${t.type} ${t.desc} ${t.emps.join(" ")} ${t.cmt}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function summarize(tasks) {
  const s = { total: tasks.length, ns: 0, wip: 0, done: 0, over: 0, dueSoon: 0, unack: 0, pending: 0, onTime: 0, closedWithPerf: 0 };
  tasks.forEach((t) => {
    if (t.status === "Not Started") s.ns += 1;
    else if (t.status === "Work in Progress") s.wip += 1;
    else s.done += 1;
    if (isOverdue(t)) s.over += 1;
    if (isDueSoon(t)) s.dueSoon += 1;
    if (!t.acknowledged && t.status !== "Completed") s.unack += 1;
    if (t.approval === "pending") s.pending += 1;
    const p = performance(t);
    if (p) {
      s.closedWithPerf += 1;
      if (p !== "Miss Target") s.onTime += 1;
    }
  });
  s.open = s.ns + s.wip;
  s.completionPct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  s.onTimePct = s.closedWithPerf ? Math.round((s.onTime / s.closedWithPerf) * 100) : 0;
  return s;
}

/** Workload per employee. Includes people who left the Projects list but still hold tasks. */
/**
 * Workload per person for exactly the given people (the Workload Master list, or all
 * Projects employees before it is set up). People not in the list are not shown, but
 * their tasks are still counted in every other total.
 */
export function employeeWorkload(tasks, people) {
  const byCode = new Map(people.map((e) => [norm(e.code), { ...e }]));
  return [...byCode.values()]
    .map((e) => {
      const mine = tasks.filter((t) => t.empCodes.some((c) => norm(c) === norm(e.code)));
      return { ...e, ...summarize(mine) };
    })
    .sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** Items that need someone to act, most urgent first. */
export function pendingActions(tasks, ctx, employees, requestsByTask = new Map()) {
  const out = [];
  tasks.forEach((t) => {
    const req = requestsByTask.get(t.id);
    if (req && canDecideRequest(req, t, ctx)) {
      out.push({
        task: t,
        kind: "request",
        rank: 0,
        label: req.kind === "deletion" ? "Deletion awaiting your approval" : `Reopen to ${req.toStatus} awaiting approval`,
      });
    }
    if (t.approval === "pending" && canDecide(t, ctx, employees)) {
      out.push({ task: t, kind: "approval", rank: 0, label: "Awaiting your approval" });
    }
    if (t.status === "Completed") return;
    if (myAckPending(t, ctx)) out.push({ task: t, kind: "ack", rank: 1, label: "Acknowledge letter" });
    if (isOverdue(t)) {
      const d = overdueDays(t);
      out.push({ task: t, kind: "overdue", rank: 2, label: `Overdue by ${d} day${d === 1 ? "" : "s"}` });
    } else if (isDueSoon(t)) {
      const d = daysToTarget(t);
      out.push({ task: t, kind: "due", rank: 3, label: d === 0 ? "Due today" : `Due in ${d} day${d === 1 ? "" : "s"}` });
    }
  });
  return out.sort((a, b) => a.rank - b.rank || a.task.tgt.localeCompare(b.task.tgt));
}

export function fmtDate(s) {
  if (!s) return "—";
  return parseIso(s).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}
export function fmtDateTime(s) {
  if (!s) return "—";
  return new Date(s).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export const STATUS_SEVERITY = { "Not Started": "neutral", "Work in Progress": "warning", Completed: "success" };
export const PRIORITY_SEVERITY = { High: "critical", Medium: "warning", Low: "neutral" };
export const PERF_SEVERITY = { "Completed before Target": "success", "Completed on Target": "info", "Miss Target": "critical" };
export const APPROVAL_SEVERITY = { pending: "info", approved: "success", rejected: "critical" };
