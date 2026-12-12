import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

function loadEnv(path) {
  const out = {};
  if (!fs.existsSync(path)) return out;
  for (const line of fs.readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

const env = {
  ...loadEnv("d:/ERP-modules-Indus-company/.env"),
  ...loadEnv("d:/ERP-modules-Indus-company/.env.server"),
};
const url = String(env.SUPABASE_URL || env.PROD_SUPABASE_URL || env.VITE_SUPABASE_URL || "").trim();
const key = String(
  env.SUPABASE_SERVICE_ROLE_KEY || env.PROD_SUPABASE_SERVICE_ROLE_KEY || ""
).trim();

if (!url || !key) {
  console.log(
    JSON.stringify({
      ok: false,
      hasUrl: Boolean(url),
      hasServiceKey: Boolean(key),
      envKeys: Object.keys(env).filter((k) => /SUPABASE|SERVICE_ROLE|VITE_SUPABASE/.test(k)),
    })
  );
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: emps, error: empErr } = await supabase
  .from("admin_ifsp_employee_master")
  .select("id, employee_code, full_name, department, designation, status")
  .or("full_name.ilike.%Jaydip%,full_name.ilike.%Makwana Jaydip%,employee_code.eq.Jaydip");

if (empErr) {
  console.log(JSON.stringify({ ok: false, step: "employee", error: empErr.message }));
  process.exit(1);
}

const matches = (emps || []).filter((e) =>
  /jaydip/i.test(String(e.full_name || "")) || /makwana/i.test(String(e.full_name || ""))
);

const ids = matches.map((e) => e.id);
const codes = matches.map((e) => String(e.employee_code || "").trim()).filter(Boolean);

const { data: lines, error: lineErr } = ids.length
  ? await supabase
      .from("admin_salary_month_lines")
      .select("*")
      .in("employee_master_id", ids)
  : { data: [], error: null };

if (lineErr) {
  console.log(JSON.stringify({ ok: false, step: "lines", error: lineErr.message }));
  process.exit(1);
}

const runIds = [...new Set((lines || []).map((l) => l.run_id).filter(Boolean))];
const { data: runs, error: runErr } = runIds.length
  ? await supabase.from("admin_salary_month_runs").select("*").in("id", runIds)
  : { data: [], error: null };
if (runErr) {
  console.log(JSON.stringify({ ok: false, step: "runs", error: runErr.message }));
  process.exit(1);
}

const { data: slips, error: slipErr } = ids.length
  ? await supabase
      .from("admin_salary_payslips")
      .select("*")
      .in("employee_master_id", ids)
  : { data: [], error: null };
if (slipErr) {
  console.log(JSON.stringify({ ok: false, step: "slips", error: slipErr.message }));
  process.exit(1);
}

const { data: allRuns, error: allRunErr } = await supabase
  .from("admin_salary_month_runs")
  .select("id, month_key, pay_year, pay_month, status, employee_count, is_locked, locked_at, locked_by, updated_at")
  .order("pay_year", { ascending: false })
  .order("pay_month", { ascending: false })
  .limit(12);
if (allRunErr) {
  console.log(JSON.stringify({ ok: false, step: "allRuns", error: allRunErr.message }));
  process.exit(1);
}

const lineSummaries = (lines || []).map((l) => {
  const cj = l.computed_json && typeof l.computed_json === "object" ? l.computed_json : {};
  const snap = l.source_snapshot_json && typeof l.source_snapshot_json === "object" ? l.source_snapshot_json : {};
  return {
    line_id: l.id,
    run_id: l.run_id,
    employee_master_id: l.employee_master_id,
    employee_code: l.employee_code,
    employee_name: l.employee_name,
    department: l.department || cj.department || snap.department || null,
    gross_wages: l.gross_wages,
    net_salary: l.net_salary,
    processed_on: l.processed_on || snap.processed_on || cj.processed_on || null,
    slip_generated_on: cj.slip_generated_on || snap.slip_generated_on || cj.slip_generated_at || null,
    has_payslip_json: Boolean(cj.payslip),
    updated_at: l.updated_at,
  };
});

console.log(
  JSON.stringify(
    {
      ok: true,
      employees: matches,
      lines: lineSummaries,
      runs: (runs || []).map((r) => ({
        id: r.id,
        month_key: r.month_key,
        status: r.status,
        employee_count: r.employee_count,
        is_locked: r.is_locked,
        locked_at: r.locked_at,
        total_net: r.total_net,
      })),
      slips: slips || [],
      recentRuns: allRuns || [],
      codes,
    },
    null,
    2
  )
);
