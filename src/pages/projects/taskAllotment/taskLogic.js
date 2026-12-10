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
  flag: "", // overdue | due-soon | unack | approval | mine
};

export const FLAG_LABEL = {
  mine: "My tasks",
  overdue: "Overdue",
  "due-soon": "Due in 3 days",
  approval: "Awaiting approval",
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
export function isAssignee(t, ctx) {
  const me = norm(ctx?.employee_code);
  return Boolean(me) && t.empCodes.some((c) => norm(c) === me);
}
export function canEdit(t, ctx) {
  return Boolean(ctx?.is_manager || (ctx?.user_id && t.createdBy === ctx.user_id));
}
export function canWork(t, ctx) {
  return canEdit(t, ctx) || isAssignee(t, ctx);
}
export function canDecide(t, ctx, employees = []) {
  if (!ctx?.can_access) return false;
  if (ctx.is_admin) return true;
  if (isAssignee(t, ctx)) return false;
  if (canEdit(t, ctx)) return true;
  const me = norm(ctx.employee_code);
  if (!me) return false;
  const byCode = new Map(employees.map((e) => [norm(e.code), e]));
  return t.empCodes.some((c) => norm(byCode.get(norm(c))?.l1Code) === me);
}
export function myAckPending(t, ctx) {
  const me = norm(ctx?.employee_code);
  return Boolean(me) && t.assignees.some((a) => norm(a.code) === me && !a.acknowledgedAt);
}

export function applyFilters(tasks, f, ctx) {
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
export function pendingActions(tasks, ctx, employees) {
  const out = [];
  tasks.forEach((t) => {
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
