import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

function loadEnv(path) {
  const out = {};
  if (!fs.existsSync(path)) return out;
  for (const line of fs.readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const env = {
  ...loadEnv("d:/ERP-modules-Indus-company/.env"),
  ...loadEnv("d:/ERP-modules-Indus-company/.env.server"),
};
const supabase = createClient(
  String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || "").trim(),
  String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const EMP_ID = 323;
const EMP_CODE = "FTC-40";
const MONTH_KEY = "2026-11";
const RUN_ID = "9ad7ba95-8d4b-4c6c-9511-1abd14b1f5ae";
const LINE_ID = "1c451fc8-2861-448e-b839-e11a6b199361";
const SLIP_ID = "ps_2026-11_323";
const DRY = process.argv.includes("--dry");

function round0(n) {
  return Math.round(Number(n) || 0);
}

function stripId(batch) {
  if (!batch || typeof batch !== "object") return { batch, changed: false };
  const ids = Array.isArray(batch.employee_ids) ? batch.employee_ids.map(String) : null;
  if (!ids || !ids.includes(String(EMP_ID))) return { batch, changed: false };
  const nextIds = ids.filter((id) => id !== String(EMP_ID));
  return {
    batch: {
      ...batch,
      employee_ids: nextIds,
      employee_count: nextIds.length,
    },
    changed: true,
  };
}

const { data: emp, error: empErr } = await supabase
  .from("admin_ifsp_employee_master")
  .select("id, employee_code, full_name")
  .eq("id", EMP_ID)
  .maybeSingle();
if (empErr || !emp || emp.employee_code !== EMP_CODE || !/jaydip/i.test(emp.full_name || "")) {
  console.log(JSON.stringify({ ok: false, step: "verify-employee", emp, error: empErr?.message }));
  process.exit(1);
}

const { data: line, error: lineErr } = await supabase
  .from("admin_salary_month_lines")
  .select("id, run_id, employee_master_id, employee_code, employee_name, net_salary")
  .eq("id", LINE_ID)
  .maybeSingle();
if (lineErr || !line || Number(line.employee_master_id) !== EMP_ID || line.run_id !== RUN_ID) {
  console.log(JSON.stringify({ ok: false, step: "verify-line", line, error: lineErr?.message }));
  process.exit(1);
}

const { data: run, error: runErr } = await supabase
  .from("admin_salary_month_runs")
  .select("*")
  .eq("id", RUN_ID)
  .maybeSingle();
if (runErr || !run || run.month_key !== MONTH_KEY) {
  console.log(JSON.stringify({ ok: false, step: "verify-run", error: runErr?.message, month: run?.month_key }));
  process.exit(1);
}

const summary = run.summary_json && typeof run.summary_json === "object" ? { ...run.summary_json } : {};
const batches = Array.isArray(summary.batches) ? summary.batches : [];
const reportBatches = Array.isArray(summary.report_batches) ? summary.report_batches : [];
let batchChanged = 0;
const nextBatches = batches.map((b) => {
  const r = stripId(b);
  if (r.changed) batchChanged += 1;
  return r.batch;
});
let reportChanged = 0;
const nextReport = reportBatches.map((b) => {
  const r = stripId(b);
  if (r.changed) reportChanged += 1;
  return r.batch;
});

const nextSummary = {
  ...summary,
  batches: nextBatches,
  ...(reportBatches.length ? { report_batches: nextReport } : {}),
};

if (DRY) {
  console.log(
    JSON.stringify(
      {
        ok: true,
        dry: true,
        employee: emp,
        line,
        last_slip_count: summary.last_slip_count,
        batchChanged,
        reportChanged,
        reportBatchSample: reportBatches.slice(-2),
      },
      null,
      2
    )
  );
  process.exit(0);
}

const { data: deletedSlip, error: slipDelErr } = await supabase
  .from("admin_salary_payslips")
  .delete()
  .eq("id", SLIP_ID)
  .eq("employee_master_id", EMP_ID)
  .eq("month_key", MONTH_KEY)
  .select("id");
if (slipDelErr) {
  console.log(JSON.stringify({ ok: false, step: "delete-slip", error: slipDelErr.message }));
  process.exit(1);
}

const { data: deletedLine, error: lineDelErr } = await supabase
  .from("admin_salary_month_lines")
  .delete()
  .eq("id", LINE_ID)
  .eq("employee_master_id", EMP_ID)
  .eq("run_id", RUN_ID)
  .select("id");
if (lineDelErr) {
  console.log(JSON.stringify({ ok: false, step: "delete-line", error: lineDelErr.message }));
  process.exit(1);
}

const { data: remaining, error: remErr } = await supabase
  .from("admin_salary_month_lines")
  .select("gross_wages, total_ded, net_salary, employee_master_id")
  .eq("run_id", RUN_ID);
if (remErr) {
  console.log(JSON.stringify({ ok: false, step: "reload-lines", error: remErr.message }));
  process.exit(1);
}

const stillThere = (remaining || []).some((l) => Number(l.employee_master_id) === EMP_ID);
let gross = 0;
let ded = 0;
let net = 0;
for (const l of remaining || []) {
  gross += Number(l.gross_wages) || 0;
  ded += Number(l.total_ded) || 0;
  net += Number(l.net_salary) || 0;
}

const { count: slipCount } = await supabase
  .from("admin_salary_payslips")
  .select("id", { count: "exact", head: true })
  .eq("month_key", MONTH_KEY);

if (typeof nextSummary.last_slip_count === "number") {
  nextSummary.last_slip_count = slipCount ?? nextSummary.last_slip_count;
}

const { error: updErr } = await supabase
  .from("admin_salary_month_runs")
  .update({
    employee_count: (remaining || []).length,
    total_gross: round0(gross),
    total_deductions: round0(ded),
    total_net: round0(net),
    summary_json: nextSummary,
    updated_at: new Date().toISOString(),
  })
  .eq("id", RUN_ID);
if (updErr) {
  console.log(JSON.stringify({ ok: false, step: "update-run", error: updErr.message }));
  process.exit(1);
}

const { data: checkSlip } = await supabase
  .from("admin_salary_payslips")
  .select("id")
  .eq("month_key", MONTH_KEY)
  .eq("employee_master_id", EMP_ID);
const { data: checkLine } = await supabase
  .from("admin_salary_month_lines")
  .select("id")
  .eq("run_id", RUN_ID)
  .eq("employee_master_id", EMP_ID);
const { data: octLine } = await supabase
  .from("admin_salary_month_lines")
  .select("id, net_salary")
  .eq("employee_master_id", EMP_ID)
  .neq("run_id", RUN_ID);

console.log(
  JSON.stringify(
    {
      ok: true,
      employee: emp.full_name,
      code: emp.employee_code,
      month: MONTH_KEY,
      deletedSlip: deletedSlip || [],
      deletedLine: deletedLine || [],
      remainingCount: (remaining || []).length,
      stillProcessed: stillThere,
      novSlipGone: !(checkSlip || []).length,
      novLineGone: !(checkLine || []).length,
      octoberKept: octLine || [],
      batchChanged,
      reportChanged,
      newTotals: {
        employee_count: (remaining || []).length,
        total_gross: round0(gross),
        total_deductions: round0(ded),
        total_net: round0(net),
      },
      slipCountForMonth: slipCount,
    },
    null,
    2
  )
);
