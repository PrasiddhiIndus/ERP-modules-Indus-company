/**
 * Revert the 2026-11-30 one-off withdraw for Ayush Pandey (9563).
 * Restores the three Nov leave requests to approved and re-applies marks/balance.
 *
 * Usage: node scripts/one-off/revert_ayush_9563_nov_leave_withdraw.mjs
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.server" });
dotenv.config();
import { createClient } from "@supabase/supabase-js";

const EMP = "9563";
const IDS = [
  "d0bb01b7-cdd4-44b9-8cfa-a1b4e768ab93", // PL 18–19
  "12140935-5c99-4536-aafb-924863b69ead", // CL 21 (+ sandwich 22)
  "72d992d4-5371-4d93-b2e0-e19fbdbf97b8", // CL 23–24
];

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const sb = createClient(url, key, { auth: { persistSession: false } });
const indus = sb.schema("indus_one");

async function balanceSnapshot(label) {
  const { data, error } = await indus
    .from("employee_leave_balances_yearly")
    .select("employee_code, year, used_pl, unused_pl, used_cl, unused_cl")
    .eq("employee_code", EMP)
    .eq("year", 2026)
    .maybeSingle();
  if (error) throw error;
  console.log(label, data);
  return data;
}

async function main() {
  const before = await balanceSnapshot("BEFORE");

  const { data: rows, error: fetchErr } = await indus
    .from("admin_leave_requests")
    .select("*")
    .in("id", IDS);
  if (fetchErr) throw fetchErr;

  for (const id of IDS) {
    const row = (rows || []).find((r) => r.id === id);
    if (!row || row.employee_code !== EMP) {
      throw new Error(`Request ${id} missing or not emp ${EMP}`);
    }
  }

  // Clear one-off remark text
  const stripRemark = (remarks) =>
    String(remarks || "")
      .split(/\r?\n/)
      .filter((line) => !/Admin one-off withdraw 2026-11-30/i.test(line))
      .join("\n")
      .trim() || null;

  // Re-approve admin rows (trigger re-applies attendance + balance deduct)
  for (const row of rows || []) {
    const st = String(row.status || "").toLowerCase();
    if (st === "approved" && String(row.overall_status || "").toUpperCase() === "APPROVED") {
      console.log(`Already approved: ${row.id}`);
      continue;
    }

    const { data: updated, error } = await indus
      .from("admin_leave_requests")
      .update({
        status: "approved",
        overall_status: "APPROVED",
        remarks: stripRemark(row.remarks),
        decided_at: row.decided_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("employee_code", EMP)
      .select("id, leave_type_code, from_date, to_date, days, status, overall_status, paid_leave_days, lwp_days, applied_day_marks");
    if (error) throw error;
    console.log("re-approved admin", updated);
  }

  // Sync LMS
  for (const id of IDS) {
    const { data, error } = await indus
      .from("leave_requests")
      .update({
        status: "approved",
        overall_status: "APPROVED",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("id, status, overall_status");
    if (error) throw error;
    console.log("lms re-approved", data);
  }

  // Ensure register marks match original leave applications
  const expectedMarks = [
    { register_date: "2026-11-18", mark: "PL", leave_request_id: IDS[0], mark_source: "leave" },
    { register_date: "2026-11-19", mark: "PL", leave_request_id: IDS[0], mark_source: "leave" },
    { register_date: "2026-11-21", mark: "CL", leave_request_id: IDS[1], mark_source: "leave" },
    { register_date: "2026-11-22", mark: "CL", leave_request_id: IDS[1], mark_source: "leave" },
    { register_date: "2026-11-23", mark: "CL", leave_request_id: IDS[2], mark_source: "leave" },
    { register_date: "2026-11-24", mark: "CL", leave_request_id: IDS[2], mark_source: "leave" },
  ];

  for (const m of expectedMarks) {
    const { data: existing } = await sb
      .from("admin_attendance_register")
      .select("register_date, mark, mark_source, leave_request_id")
      .eq("employee_code", EMP)
      .eq("register_date", m.register_date)
      .maybeSingle();

    if (
      existing &&
      String(existing.mark).toUpperCase() === m.mark &&
      String(existing.leave_request_id || "") === m.leave_request_id
    ) {
      console.log("mark ok", m.register_date, existing.mark);
      continue;
    }

    const payload = {
      employee_code: EMP,
      register_date: m.register_date,
      month_key: m.register_date.slice(0, 7),
      mark: m.mark,
      mark_source: m.mark_source,
      leave_request_id: m.leave_request_id,
      updated_at: new Date().toISOString(),
    };

    if (existing) {
      const { error } = await sb
        .from("admin_attendance_register")
        .update(payload)
        .eq("employee_code", EMP)
        .eq("register_date", m.register_date);
      if (error) throw error;
      console.log("mark updated", m.register_date, m.mark);
    } else {
      const { error } = await sb.from("admin_attendance_register").insert({
        ...payload,
        created_at: new Date().toISOString(),
      });
      if (error) throw error;
      console.log("mark inserted", m.register_date, m.mark);
    }
  }

  // Reset leave attendance mark rows to unreverted with original applied marks
  const { error: lamErr } = await indus
    .from("admin_leave_attendance_marks")
    .update({ reverted: false })
    .in("leave_request_id", IDS);
  if (lamErr) throw lamErr;

  // Fix PL request metadata if trigger wrote LWP while unused was briefly wrong
  const { error: plFixErr } = await indus
    .from("admin_leave_requests")
    .update({
      paid_leave_days: 2,
      lwp_days: 0,
      applied_day_marks: [
        { date: "2026-11-18", mark: "PL", paid_amount: 1 },
        { date: "2026-11-19", mark: "PL", paid_amount: 1 },
      ],
      updated_at: new Date().toISOString(),
    })
    .eq("id", IDS[0])
    .eq("employee_code", EMP);
  if (plFixErr) throw plFixErr;

  // Ensure PL balance deducted if trigger skipped (idempotent vs current unused)
  const afterTrigger = await balanceSnapshot("AFTER_TRIGGER");
  const { data: plLedger } = await indus
    .from("admin_leave_balance_ledger")
    .select("entry_type, delta_days, note, created_at")
    .eq("leave_request_id", IDS[0])
    .order("created_at", { ascending: false });
  console.log("PL ledger tail", plLedger?.slice(0, 5));

  const hasPostRevertDeduct = (plLedger || []).some(
    (e) => e.entry_type === "deduct" && String(e.created_at) >= "2026-11-30T10:58:00"
  );

  if (!hasPostRevertDeduct && Number(afterTrigger?.unused_pl) >= 2) {
    const { data: balFixed, error: balErr } = await indus
      .from("employee_leave_balances_yearly")
      .update({
        used_pl: Number(afterTrigger.used_pl || 0) + 2,
        unused_pl: Math.max(Number(afterTrigger.unused_pl || 0) - 2, 0),
        processed_at: new Date().toISOString(),
      })
      .eq("employee_code", EMP)
      .eq("year", 2026)
      .select("used_pl, unused_pl, used_cl, unused_cl")
      .maybeSingle();
    if (balErr) throw balErr;
    const { error: ledErr } = await indus.from("admin_leave_balance_ledger").insert({
      leave_request_id: IDS[0],
      employee_code: EMP,
      year: 2026,
      leave_type_code: "PL",
      delta_days: -2,
      entry_type: "deduct",
      note: "Admin one-off revert withdraw 2026-11-30: PL balance re-deducted",
    });
    if (ledErr) throw ledErr;
    console.log("manual PL re-deduct", balFixed);
  }

  const after = await balanceSnapshot("AFTER");
  const { data: marks } = await sb
    .from("admin_attendance_register")
    .select("register_date, mark, mark_source, leave_request_id")
    .eq("employee_code", EMP)
    .gte("register_date", "2026-11-18")
    .lte("register_date", "2026-11-24")
    .order("register_date");
  console.log("register 18–24", marks);

  const { data: statusRows } = await indus
    .from("admin_leave_requests")
    .select("id, status, overall_status, leave_type_code, from_date, to_date, days, paid_leave_days, lwp_days")
    .in("id", IDS);
  console.log("final requests", statusRows);

  const { data: lms } = await indus.from("leave_requests").select("id, status, overall_status").in("id", IDS);
  console.log("final lms", lms);

  console.log("Started from", before);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
