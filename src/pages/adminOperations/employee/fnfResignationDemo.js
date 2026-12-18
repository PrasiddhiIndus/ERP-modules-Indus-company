/**
 * Isolated F&F resignation demo store.
 *
 * Swap this module for a live INDUS-One adapter later. Demo records never
 * read or write Employee Master, notifications, or INDUS-One access.
 */

export const FNF_DEMO_STORAGE_KEY = "indus_erp_fnf_resignation_demo_v1";
export const FNF_DEMO_HR_MANAGER = "Neha Kapoor";

export const RESIGNATION_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
};

export const FNF_STATUS = {
  INITIATED: "initiated",
  HELD: "held",
  COMPLETED: "completed",
};

export const FNF_STATUS_OPTIONS = [
  { value: FNF_STATUS.INITIATED, label: "F&F Initiated" },
  { value: FNF_STATUS.HELD, label: "Held" },
  { value: FNF_STATUS.COMPLETED, label: "Completed" },
];

export const FNF_CHECKLIST = [
  { key: "salarySettled", label: "Pending salary payments settled" },
  { key: "slipsProcessed", label: "Salary slips and outstanding payments processed" },
  { key: "recoveriesSettled", label: "Recoveries and deductions settled" },
  { key: "settlementCompleted", label: "Full & Final settlement completed" },
  { key: "exitDocumentsIssued", label: "Official relieving and exit documents issued" },
];

const EMPTY_CHECKLIST = {
  salarySettled: false,
  slipsProcessed: false,
  recoveriesSettled: false,
  settlementCompleted: false,
  exitDocumentsIssued: false,
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nowIso() {
  return new Date().toISOString();
}

function pushHistory(record, title, meta, at = nowIso()) {
  record.history = [...(record.history || []), { at, title, meta }];
}

function pushNotice(state, notice) {
  state.notifications = [
    {
      id: `n-${Date.now()}-${state.notifications.length + 1}`,
      at: notice.at || nowIso(),
      ...notice,
    },
    ...(state.notifications || []),
  ];
}

export function resignationStatusLabel(status) {
  if (status === RESIGNATION_STATUS.APPROVED) return "Approved";
  if (status === RESIGNATION_STATUS.REJECTED) return "Rejected";
  return "Pending Approval";
}

export function resignationStatusSeverity(status) {
  if (status === RESIGNATION_STATUS.APPROVED) return "info";
  if (status === RESIGNATION_STATUS.REJECTED) return "critical";
  return "warning";
}

export function fnfStatusLabel(status) {
  if (status === FNF_STATUS.HELD) return "Held";
  if (status === FNF_STATUS.COMPLETED) return "Completed";
  if (status === FNF_STATUS.INITIATED) return "F&F Initiated";
  return "Not started";
}

export function fnfStatusSeverity(status) {
  if (status === FNF_STATUS.COMPLETED) return "info";
  if (status === FNF_STATUS.HELD) return "high";
  if (status === FNF_STATUS.INITIATED) return "warning";
  return "neutral";
}

export function employmentStatusFor(record) {
  return record?.fnfStatus === FNF_STATUS.COMPLETED ? "Inactive" : "Active";
}

export function accessStatusFor(record) {
  return record?.fnfStatus === FNF_STATUS.COMPLETED ? "Revoked" : "Active";
}

export function checklistComplete(record) {
  return FNF_CHECKLIST.every((item) => Boolean(record?.checklist?.[item.key]));
}

export function pendingChecklistLabels(record) {
  return FNF_CHECKLIST.filter((item) => !record?.checklist?.[item.key]).map((item) => item.label);
}

export function createSeedState() {
  return {
    version: 1,
    records: [
      {
        id: "demo-ff-01",
        demo: true,
        employeeName: "Ananya Mehta",
        employeeCode: "DEMO-FF-01",
        department: "Design",
        designation: "Product Designer",
        reportingHod: "Priya Shah",
        dateOfJoining: "2023-04-10",
        resignationDate: "2026-12-12",
        proposedLastWorkingDay: "2027-01-11",
        lastWorkingDay: "2027-01-11",
        reason: "Relocating to another city for family reasons.",
        resignationStatus: RESIGNATION_STATUS.PENDING,
        hodDecision: null,
        hodDecisionBy: "",
        hodDecisionAt: "",
        hodComment: "",
        fnfStatus: null,
        checklist: { ...EMPTY_CHECKLIST },
        history: [
          {
            at: "2026-12-12T10:15:00.000Z",
            title: "Resignation submitted in INDUS-One",
            meta: "Demo application received from Ananya Mehta",
          },
          {
            at: "2026-12-12T10:16:00.000Z",
            title: "Approval request sent to HOD",
            meta: "Demo notification queued for Priya Shah",
          },
        ],
      },
      {
        id: "demo-ff-02",
        demo: true,
        employeeName: "Vikram Desai",
        employeeCode: "DEMO-FF-02",
        department: "Operations",
        designation: "Site Engineer",
        reportingHod: "Rahul Nair",
        dateOfJoining: "2021-08-02",
        resignationDate: "2026-12-01",
        proposedLastWorkingDay: "2026-12-31",
        lastWorkingDay: "2026-12-31",
        reason: "Accepted a role closer to hometown.",
        resignationStatus: RESIGNATION_STATUS.APPROVED,
        hodDecision: RESIGNATION_STATUS.APPROVED,
        hodDecisionBy: "Rahul Nair",
        hodDecisionAt: "2026-12-03T09:40:00.000Z",
        hodComment: "Approved. Please complete site handover before last working day.",
        fnfStatus: FNF_STATUS.INITIATED,
        checklist: {
          salarySettled: true,
          slipsProcessed: true,
          recoveriesSettled: false,
          settlementCompleted: false,
          exitDocumentsIssued: false,
        },
        history: [
          {
            at: "2026-12-01T08:20:00.000Z",
            title: "Resignation submitted in INDUS-One",
            meta: "Demo application received from Vikram Desai",
          },
          {
            at: "2026-12-01T08:21:00.000Z",
            title: "Approval request sent to HOD",
            meta: "Demo notification queued for Rahul Nair",
          },
          {
            at: "2026-12-03T09:40:00.000Z",
            title: "HOD approved resignation",
            meta: "Rahul Nair · Approved",
          },
          {
            at: "2026-12-03T09:41:00.000Z",
            title: "HR Manager notified",
            meta: `Demo notification queued for ${FNF_DEMO_HR_MANAGER}`,
          },
          {
            at: "2026-12-04T11:05:00.000Z",
            title: "F&F Initiated",
            meta: "HR started full and final settlement",
          },
        ],
      },
      {
        id: "demo-ff-03",
        demo: true,
        employeeName: "Meera Iyer",
        employeeCode: "DEMO-FF-03",
        department: "Accounts",
        designation: "Accounts Officer",
        reportingHod: "Kavita Menon",
        dateOfJoining: "2020-01-15",
        resignationDate: "2026-11-20",
        proposedLastWorkingDay: "2026-12-20",
        lastWorkingDay: "2026-12-20",
        reason: "Pursuing higher studies.",
        resignationStatus: RESIGNATION_STATUS.APPROVED,
        hodDecision: RESIGNATION_STATUS.APPROVED,
        hodDecisionBy: "Kavita Menon",
        hodDecisionAt: "2026-11-22T14:10:00.000Z",
        hodComment: "Approved after notice-period confirmation.",
        fnfStatus: FNF_STATUS.HELD,
        checklist: {
          salarySettled: true,
          slipsProcessed: true,
          recoveriesSettled: true,
          settlementCompleted: true,
          exitDocumentsIssued: false,
        },
        history: [
          {
            at: "2026-11-20T07:50:00.000Z",
            title: "Resignation submitted in INDUS-One",
            meta: "Demo application received from Meera Iyer",
          },
          {
            at: "2026-11-20T07:51:00.000Z",
            title: "Approval request sent to HOD",
            meta: "Demo notification queued for Kavita Menon",
          },
          {
            at: "2026-11-22T14:10:00.000Z",
            title: "HOD approved resignation",
            meta: "Kavita Menon · Approved",
          },
          {
            at: "2026-11-22T14:11:00.000Z",
            title: "HR Manager notified",
            meta: `Demo notification queued for ${FNF_DEMO_HR_MANAGER}`,
          },
          {
            at: "2026-12-10T16:30:00.000Z",
            title: "F&F Held",
            meta: "Held until relieving letter is issued",
          },
        ],
      },
    ],
    notifications: [
      {
        id: "n-seed-1",
        at: "2026-12-12T10:16:00.000Z",
        audience: "HOD",
        recipient: "Priya Shah",
        title: "Resignation approval needed",
        message: "Ananya Mehta submitted a resignation. Demo notice only — no INDUS-One message was sent.",
      },
      {
        id: "n-seed-2",
        at: "2026-12-03T09:41:00.000Z",
        audience: "HR Manager",
        recipient: FNF_DEMO_HR_MANAGER,
        title: "Resignation accepted",
        message: "Vikram Desai’s resignation was approved. Demo notice only.",
      },
      {
        id: "n-seed-3",
        at: "2026-11-22T14:12:00.000Z",
        audience: "Employee",
        recipient: "Meera Iyer",
        title: "Resignation approved",
        message: "Your resignation was approved by Kavita Menon. Demo notice only.",
      },
    ],
  };
}

function defaultStorage() {
  if (typeof window === "undefined" || !window.localStorage) return null;
  return window.localStorage;
}

export function loadDemoState(storage = defaultStorage()) {
  if (!storage) return createSeedState();
  try {
    const raw = storage.getItem(FNF_DEMO_STORAGE_KEY);
    if (!raw) return createSeedState();
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.records) || parsed.records.length === 0) {
      return createSeedState();
    }
    return parsed;
  } catch {
    return createSeedState();
  }
}

export function saveDemoState(state, storage = defaultStorage()) {
  if (!storage) return state;
  storage.setItem(FNF_DEMO_STORAGE_KEY, JSON.stringify(state));
  return state;
}

export function resetDemoState(storage = defaultStorage()) {
  const seed = createSeedState();
  saveDemoState(seed, storage);
  return seed;
}

function findRecord(state, caseId) {
  return (state.records || []).find((row) => row.id === caseId) || null;
}

export function applyHodDecision(state, caseId, { decision, comment = "", decidedAt = nowIso() } = {}) {
  const next = clone(state);
  const record = findRecord(next, caseId);
  if (!record) return { state, error: "Demo resignation was not found." };
  if (record.resignationStatus !== RESIGNATION_STATUS.PENDING) {
    return { state, error: "This resignation already has a HOD decision." };
  }
  if (decision !== RESIGNATION_STATUS.APPROVED && decision !== RESIGNATION_STATUS.REJECTED) {
    return { state, error: "Choose Approve or Reject." };
  }

  record.resignationStatus = decision;
  record.hodDecision = decision;
  record.hodDecisionBy = record.reportingHod;
  record.hodDecisionAt = decidedAt;
  record.hodComment = String(comment || "").trim();

  if (decision === RESIGNATION_STATUS.APPROVED) {
    record.fnfStatus = FNF_STATUS.INITIATED;
    record.lastWorkingDay = record.proposedLastWorkingDay;
    pushHistory(record, "HOD approved resignation", `${record.reportingHod} · Approved`, decidedAt);
    pushHistory(record, "Moved to Resignation Accepted", "Employment remains Active until F&F is completed", decidedAt);
    pushHistory(record, "F&F Initiated", "HR can now process settlement", decidedAt);
    pushNotice(next, {
      at: decidedAt,
      audience: "Employee",
      recipient: record.employeeName,
      title: "Resignation approved",
      message: `Your resignation was approved by ${record.reportingHod}. Demo notice only — no INDUS-One message was sent.`,
    });
    pushNotice(next, {
      at: decidedAt,
      audience: "HR Manager",
      recipient: FNF_DEMO_HR_MANAGER,
      title: "Resignation accepted",
      message: `${record.employeeName} moved to Resignation Accepted. Demo notice only.`,
    });
  } else {
    pushHistory(record, "HOD rejected resignation", `${record.reportingHod} · Rejected`, decidedAt);
    pushNotice(next, {
      at: decidedAt,
      audience: "Employee",
      recipient: record.employeeName,
      title: "Resignation rejected",
      message: `Your resignation was rejected by ${record.reportingHod}. Demo notice only — no INDUS-One message was sent.`,
    });
  }

  return { state: next, error: "" };
}

export function setFnfStatus(state, caseId, status, at = nowIso()) {
  const next = clone(state);
  const record = findRecord(next, caseId);
  if (!record) return { state, error: "Demo resignation was not found." };
  if (record.resignationStatus !== RESIGNATION_STATUS.APPROVED) {
    return { state, error: "F&F status can be updated only after HOD approval." };
  }
  if (![FNF_STATUS.INITIATED, FNF_STATUS.HELD, FNF_STATUS.COMPLETED].includes(status)) {
    return { state, error: "Choose F&F Initiated, Held, or Completed." };
  }
  if (record.fnfStatus === FNF_STATUS.COMPLETED && status !== FNF_STATUS.COMPLETED) {
    return { state, error: "Completed F&F stays closed in this demo. Reset demo data to reopen the case." };
  }
  if (status === FNF_STATUS.COMPLETED && !checklistComplete(record)) {
    return {
      state,
      error: `Complete these items before marking F&F Completed: ${pendingChecklistLabels(record).join("; ")}.`,
    };
  }

  const previous = record.fnfStatus;
  record.fnfStatus = status;
  if (previous !== status) {
    pushHistory(record, fnfStatusLabel(status), `F&F status updated from ${fnfStatusLabel(previous)}`, at);
  }
  if (status === FNF_STATUS.COMPLETED) {
    pushHistory(record, "Employment marked Inactive", "INDUS-One access revoked in this demo only", at);
    pushNotice(next, {
      at,
      audience: "Employee",
      recipient: record.employeeName,
      title: "Full & Final completed",
      message: "Demo settlement is complete. Employment is Inactive and demo INDUS-One access is revoked.",
    });
  }

  return { state: next, error: "" };
}

export function setChecklistItem(state, caseId, key, done, at = nowIso()) {
  const next = clone(state);
  const record = findRecord(next, caseId);
  if (!record) return { state, error: "Demo resignation was not found." };
  if (record.resignationStatus !== RESIGNATION_STATUS.APPROVED) {
    return { state, error: "Settlement checks start after HOD approval." };
  }
  if (record.fnfStatus === FNF_STATUS.COMPLETED) {
    return { state, error: "Completed F&F checks cannot be changed." };
  }
  if (!FNF_CHECKLIST.some((item) => item.key === key)) {
    return { state, error: "Unknown settlement check." };
  }
  record.checklist = { ...EMPTY_CHECKLIST, ...(record.checklist || {}), [key]: Boolean(done) };
  const item = FNF_CHECKLIST.find((row) => row.key === key);
  pushHistory(record, done ? "Settlement check completed" : "Settlement check reopened", item.label, at);
  return { state: next, error: "" };
}

export function raisedRecords(state) {
  return (state?.records || []).filter((row) => row.demo);
}

export function acceptedRecords(state) {
  return raisedRecords(state).filter((row) => row.resignationStatus === RESIGNATION_STATUS.APPROVED);
}

export function demoKpis(state) {
  const rows = raisedRecords(state);
  return {
    pending: rows.filter((row) => row.resignationStatus === RESIGNATION_STATUS.PENDING).length,
    accepted: rows.filter((row) => row.resignationStatus === RESIGNATION_STATUS.APPROVED).length,
    inProgress: rows.filter(
      (row) => row.fnfStatus === FNF_STATUS.INITIATED || row.fnfStatus === FNF_STATUS.HELD
    ).length,
    completed: rows.filter((row) => row.fnfStatus === FNF_STATUS.COMPLETED).length,
  };
}
