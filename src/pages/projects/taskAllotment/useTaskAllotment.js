import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../../../lib/toast";
import * as api from "./taskAllotmentApi";

const EMPTY_LOOKUPS = { clients: [], sites: [], enquiries: [] };

/**
 * Loads Task Allotment data (access context, employees, lookups, tasks) and exposes
 * mutations. Every mutation re-reads the task list so the UI always shows database state.
 */
export function useTaskAllotment() {
  const [ctx, setCtx] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [lookups, setLookups] = useState(EMPTY_LOOKUPS);
  const [tasks, setTasks] = useState([]);
  // Pending change requests (status change of a Completed task / deletion), one per task at most.
  const [requests, setRequests] = useState([]);
  // null = Workload Master not set up yet (falls back to all Projects employees)
  const [workloadMembers, setWorkloadMembers] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const context = await api.fetchContext();
      if (!alive.current) return;
      setCtx(context);
      if (!context?.can_access) {
        setTasks([]);
        return;
      }
      const [emps, look, list, reqs, members] = await Promise.all([
        api.fetchEmployees(),
        api.fetchLookups(),
        api.fetchTasks(),
        api.fetchPendingRequests().catch((err) => {
          toast.error("Approval requests", err.message);
          return [];
        }),
        api.fetchWorkloadMembers().catch((err) => {
          toast.error("Workload Master", err.message);
          return null;
        }),
      ]);
      if (!alive.current) return;
      setWorkloadMembers(members);
      setEmployees(emps);
      setLookups(look);
      setTasks(list);
      setRequests(reqs);
    } catch (err) {
      if (alive.current) setError(err.message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  const refreshTasks = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setRefreshing(true);
    try {
      const [list, reqs] = await Promise.all([api.fetchTasks(), api.fetchPendingRequests().catch(() => null)]);
      if (alive.current) {
        setTasks(list);
        if (reqs) setRequests(reqs);
      }
    } catch (err) {
      if (!silent) toast.error("Could not refresh", err.message);
    } finally {
      if (alive.current) setRefreshing(false);
    }
  }, []);

  const refreshLookups = useCallback(async () => {
    try {
      const look = await api.fetchLookups();
      if (alive.current) setLookups(look);
    } catch {
      // suggestions only — keep the previous list
    }
  }, []);

  const refreshWorkload = useCallback(async () => {
    try {
      const members = await api.fetchWorkloadMembers();
      if (alive.current) setWorkloadMembers(members);
    } catch (err) {
      toast.error("Could not refresh Workload Master", err.message);
    }
  }, []);

  /** Workload Master changes only touch the display list, so only that list is re-read. */
  const runWorkload = useCallback(
    async (fn, success, successMsg) => {
      setBusy(true);
      try {
        const data = await fn();
        toast.success(success, typeof successMsg === "function" ? successMsg(data) : successMsg || "");
        await refreshWorkload();
        return { ok: true, data };
      } catch (err) {
        toast.error("Not saved", err.message);
        refreshWorkload();
        return { ok: false, error: err.message };
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [refreshWorkload]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Pick up colleagues' changes when the user comes back to the tab.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === "visible" && ctx?.can_access) refreshTasks({ silent: true });
    };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [ctx, refreshTasks]);

  /** Runs a mutation, toasts the outcome, refreshes. Returns { ok, data, error }. */
  const run = useCallback(
    async (fn, { success, successMsg, refreshLookupsAfter = false } = {}) => {
      setBusy(true);
      try {
        const data = await fn();
        if (success) toast.success(success, typeof successMsg === "function" ? successMsg(data) : successMsg || "");
        await refreshTasks({ silent: true });
        if (refreshLookupsAfter) refreshLookups();
        return { ok: true, data };
      } catch (err) {
        toast.error("Not saved", err.message);
        // The row may have moved on (conflict / deleted) — show the current state.
        refreshTasks({ silent: true });
        return { ok: false, error: err.message };
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [refreshTasks, refreshLookups]
  );

  const actions = {
    create: (form) => run(() => api.createTask(form), { success: "Task allotted", successMsg: "Allotment letter issued.", refreshLookupsAfter: true }),
    update: (id, form, expectedUpdatedAt) =>
      run(() => api.updateTask(id, form, expectedUpdatedAt), { success: "Task updated", refreshLookupsAfter: true }),
    setStatus: (id, status, note) =>
      run(() => api.setTaskStatus(id, status, note), {
        success: "Status updated",
        successMsg: (approval) => (approval === "pending" ? "Sent for approval." : status),
      }),
    comment: (id, text) => run(() => api.commentTask(id, text), { success: "Comment saved" }),
    acknowledge: (id, code) => run(() => api.acknowledgeTask(id, code), { success: "Acknowledgement recorded" }),
    decide: (id, approve, note) =>
      run(() => api.decideCompletion(id, approve, note), { success: approve ? "Completion approved" : "Returned to assignee" }),
    requestStatus: (id, status, reason, expectedUpdatedAt) =>
      run(() => api.requestStatusChange(id, status, reason, expectedUpdatedAt), {
        success: "Sent for L1 approval",
        successMsg: `The task stays Completed until an L1 approves the change to ${status}.`,
      }),
    requestDeletion: (id, reason, expectedUpdatedAt) =>
      run(() => api.requestDeletion(id, reason, expectedUpdatedAt), {
        success: "Deletion sent for L1 approval",
        successMsg: "The task stays in the register until an L1 approves.",
      }),
    deleteTask: (id, reason) =>
      run(() => api.deleteTask(id, reason), {
        success: "Task deleted",
        successMsg: "The task is removed from the register. Its history is kept.",
      }),
    decideRequest: (requestId, approve, note) =>
      run(() => api.decideRequest(requestId, approve, note), {
        success: approve ? "Request approved" : "Request rejected",
        successMsg: (res) =>
          res === "superseded" ? "The task changed after the request, so nothing was applied." : approve ? "The change is now effective." : "The task is unchanged.",
      }),
    cancelRequest: (requestId) => run(() => api.cancelRequest(requestId), { success: "Request withdrawn" }),
    addWorkload: (codes) =>
      runWorkload(() => api.addWorkloadMembers(codes), "Employees added", (n) =>
        n ? `${n} employee${n === 1 ? "" : "s"} now shown in Employee Workload.` : "They were already in the list."
      ),
    removeWorkload: (code, name) =>
      runWorkload(() => api.removeWorkloadMember(code), "Employee removed", `${name || "The employee"} is removed from the Workload Master. Their existing tasks are unchanged.`),
  };

  return { ctx, employees, lookups, tasks, requests, workloadMembers, loading, refreshing, error, busy, reload: loadAll, refreshTasks, actions };
}
