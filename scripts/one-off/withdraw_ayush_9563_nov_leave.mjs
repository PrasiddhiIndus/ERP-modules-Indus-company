/**
 * One-off: withdraw Ayush Pandey (9563) approved leave for
 * 18–19 Nov (PL), 21–22 Nov (CL), 23–24 Nov (CL) and restore balances.
 *
 * Live constraints: status allows cancelled (not withdrawn);
 * overall_status allows REJECTED (uppercase). Matches Indus One withdraw
 * display (cancelled / overall REJECTED with L1 APPROVED → Withdrawn).
 *
 * Does not change the app 3-day withdraw validation for other users.
 *
 * Usage: node scripts/one-off/withdraw_ayush_9563_nov_leave.mjs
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
    .select("id, employee_code, leave_type_code, from_date, to_date, days, status, overall_status, l1_status, l2_status, remarks")
    .in("id", IDS);
  if (fetchErr) throw fetchErr;

  for (const id of IDS) {
    const row = (rows || []).find((r) => r.id === id);
    if (!row || row.employee_code !== EMP) {
      throw new Error(`Request ${id} missing or not emp ${EMP}`);
    }
    console.log("target", row);
  }

  const remarkSuffix =
    "Admin one-off withdraw 2026-11-30: restore Nov leave (app 3-day rule blocked employee withdraw).";

  // One-by-one so a failure does not leave a partial multi-id update opaque.
  for (const row of rows || []) {
    if (String(row.status).toLowerCase() !== "approved") {
      console.log(`Skip ${row.id}: status=${row.status}`);
      continue;
    }
    const remarks = [String(row.remarks || "").trim(), remarkSuffix].filter(Boolean).join("\n");
    const { data: adminUpdated, error: adminErr } = await indus
      .from("admin_leave_requests")
      .update({
        // Indus One withdraw shape on this DB's check constraints
        status: "cancelled",
        overall_status: "REJECTED",
        remarks,
        decided_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("employee_code", EMP)
      .eq("status", "approved")
      .select("id, leave_type_code, from_date, to_date, days, status, overall_status");
    if (adminErr) throw adminErr;
    console.log("admin cancelled/withdrawn", adminUpdated);

    const { data: lmsUpdated, error: lmsErr } = await indus
      .from("leave_requests")
      .update({
        status: "cancelled",
        overall_status: "REJECTED",
        decided_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("status", "approved")
      .select("id, status, overall_status");
    if (lmsErr) throw lmsErr;
    console.log("lms cancelled/withdrawn", lmsUpdated);
  }

  // Clear orphan PL/CL cells leave-revert may skip (manual / unlinked).
  const { data: cleared, error: clearErr } = await sb
    .from("admin_attendance_register")
    .delete()
    .eq("employee_code", EMP)
    .in("register_date", ["2026-11-18", "2026-11-19", "2026-11-21"])
    .in("mark", ["PL", "CL"])
    .select("register_date, mark");
  if (clearErr) throw clearErr;
  console.log("cleared orphan register rows", cleared);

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
    .select("id, status, overall_status, leave_type_code, from_date, to_date, days, l1_status, l2_status")
    .in("id", IDS);
  console.log("final request status", statusRows);

  const { data: ledger } = await indus
    .from("admin_leave_balance_ledger")
    .select("leave_request_id, leave_type_code, delta_days, entry_type, note, created_at")
    .in("leave_request_id", IDS)
    .order("created_at");
  console.log("ledger", ledger);

  const expectedPl = Number(before?.unused_pl || 0) + 2;
  const expectedCl = Number(before?.unused_cl || 0) + 4;
  if (Number(after?.unused_pl) !== expectedPl || Number(after?.unused_cl) !== expectedCl) {
    console.warn(
      `Balance check: expected unused_pl=${expectedPl} unused_cl=${expectedCl}, got unused_pl=${after?.unused_pl} unused_cl=${after?.unused_cl}`
    );
    process.exitCode = 2;
  } else {
    console.log("Balance restored as expected (+2 PL, +4 CL).");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
