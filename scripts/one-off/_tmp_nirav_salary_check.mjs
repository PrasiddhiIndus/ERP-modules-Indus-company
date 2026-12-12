import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config({ path: ".env.server" });
dotenv.config();

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase creds");
  process.exit(1);
}

const sb = createClient(url, key, { auth: { persistSession: false } });

const { data: emp, error: empErr } = await sb
  .from("admin_ifsp_employee_master")
  .select("id, employee_id, employee_code, full_name, department, designation, date_of_joining, status")
  .eq("employee_code", "2086")
  .maybeSingle();
if (empErr) throw empErr;
console.log("EMP", emp);

const { data: ctc, error: ctcErr } = await sb
  .from("admin_salary_structures")
  .select("*")
  .eq("employee_master_id", emp.id)
  .order("wef_date", { ascending: false });
if (ctcErr) console.log("CTC_ERR", ctcErr.message);
else {
  for (const row of ctc || []) {
    const keep = [
      "id",
      "structure_version",
      "status",
      "wef_date",
      "declared",
      "gross_monthly",
      "basic_monthly",
      "hra_monthly",
      "conveyance_monthly",
      "stat_bonus_monthly",
      "medical_monthly",
      "special_monthly",
      "pf_employee_monthly",
      "pt_monthly",
      "esic_employee_monthly",
      "take_home_monthly",
      "ctc_monthly",
      "employee_category",
    ];
    const slim = {};
    for (const k of keep) if (row[k] !== undefined) slim[k] = row[k];
    slim.keys = Object.keys(row).filter((k) => /gross|basic|hra|convey|bonus|medical|special|pf|pt|esic|take|ctc|loan|wef|declar|version|status|category/i.test(k));
    console.log("CTC", slim);
  }
}

const { data: runs, error: runErr } = await sb
  .from("admin_salary_month_runs")
  .select("id, month_key, is_locked, status, revision_no")
  .in("month_key", ["2026-10", "2026-11"]);
if (runErr) throw runErr;
console.log("RUNS", runs);

const runIds = (runs || []).map((r) => r.id);
const { data: lines, error: lineErr } = await sb
  .from("admin_salary_month_lines")
  .select(
    "id, run_id, employee_master_id, employee_code, employee_name, present_days, total_days, salary_rate, gross_wages, basic_earned, hra_earned, special_allowance, emp_pf, emp_esic, pt_amount, loan, sal_adv, unpaid_paid, tds, total_ded, net_salary, bank_amount"
  )
  .eq("employee_master_id", emp.id)
  .in("run_id", runIds);
if (lineErr) console.log("LINE_ERR", lineErr.message);
else console.log("LINES", lines);

const { data: attRows, error: attErr } = await sb
  .from("admin_attendance_register")
  .select("*")
  .eq("employee_code", "2086")
  .eq("month_key", "2026-11");
if (attErr) console.log("ATT_ERR", attErr.message);
else {
  const row = attRows?.[0];
  console.log("ATT_COUNT", attRows?.length || 0, "KEYS", row ? Object.keys(row) : []);
  if (row) {
    const marks = row.day_marks || row.marks || row.attendance || null;
    console.log("MARKS", marks);
  }
}

const { data: loan, error: loanErr } = await sb
  .from("admin_salary_loans")
  .select("id, employee_master_id, installment_amount, start_month, status, balance_amount, monthly_installment")
  .eq("employee_master_id", emp.id);
if (loanErr) console.log("LOAN_ERR", loanErr.message);
else console.log("LOANS", loan);
