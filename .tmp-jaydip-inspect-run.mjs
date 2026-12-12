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

const runId = "9ad7ba95-8d4b-4c6c-9511-1abd14b1f5ae";
const { data: run, error } = await supabase.from("admin_salary_month_runs").select("*").eq("id", runId).maybeSingle();
if (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  process.exit(1);
}

const summary = run?.summary_json && typeof run.summary_json === "object" ? run.summary_json : {};
const batches = Array.isArray(summary.process_batches)
  ? summary.process_batches
  : Array.isArray(summary.batches)
    ? summary.batches
    : [];

const { data: lines, error: lineErr } = await supabase
  .from("admin_salary_month_lines")
  .select("id, employee_master_id, employee_code, employee_name, gross_wages, total_ded, net_salary")
  .eq("run_id", runId);
if (lineErr) {
  console.log(JSON.stringify({ ok: false, error: lineErr.message }));
  process.exit(1);
}

const jaydip = (lines || []).filter((l) => Number(l.employee_master_id) === 323);
const totals = (lines || []).reduce(
  (acc, l) => {
    acc.gross += Number(l.gross_wages) || 0;
    acc.ded += Number(l.total_ded) || 0;
    acc.net += Number(l.net_salary) || 0;
    return acc;
  },
  { gross: 0, ded: 0, net: 0 }
);

const batchHits = batches.map((b, i) => ({
  i,
  keys: Object.keys(b || {}),
  process_mode: b.process_mode || b.mode,
  processed_on: b.processed_on,
  employee_count: b.employee_count,
  employee_ids: Array.isArray(b.employee_ids) ? b.employee_ids : null,
  hasJaydip: Array.isArray(b.employee_ids) ? b.employee_ids.map(String).includes("323") : null,
  departments: b.departments || null,
}));

console.log(
  JSON.stringify(
    {
      ok: true,
      run: {
        id: run.id,
        month_key: run.month_key,
        status: run.status,
        employee_count: run.employee_count,
        total_gross: run.total_gross,
        total_deductions: run.total_deductions,
        total_net: run.total_net,
        is_locked: run.is_locked,
        summary_keys: Object.keys(summary),
      },
      lineCount: (lines || []).length,
      jaydip,
      computedTotals: {
        employee_count: (lines || []).length,
        total_gross: Math.round(totals.gross),
        total_deductions: Math.round(totals.ded),
        total_net: Math.round(totals.net),
      },
      batchHits,
      batchesRawPreview: batches.slice(-5),
    },
    null,
    2
  )
);
