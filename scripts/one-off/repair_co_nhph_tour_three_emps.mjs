/**
 * Repair missing C/O for tour-on-NH/PH (three employees / four dates only).
 *
 * 1) Links approved tour_request_id + remark on the NH/PH register cell
 * 2) Relies on comp_off_tour_weekoff_cell trigger to earn; verifies ledger
 *
 * Usage: node scripts/one-off/repair_co_nhph_tour_three_emps.mjs
 */
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "package.json"));
const dotenv = require("dotenv");
const { createClient } = require("@supabase/supabase-js");

dotenv.config({ path: path.join(root, ".env.server") });
dotenv.config({ path: path.join(root, ".env") });

const TARGETS = [
  {
    employee_code: "FTC-25",
    register_date: "2026-11-09",
    tour_request_id: "d505780c-4a20-469e-a230-d4d74b31fe06",
  },
  {
    employee_code: "FTC-67",
    register_date: "2026-11-09",
    tour_request_id: "b8b6d503-df97-4b50-ae69-fec2d0e1310f",
  },
  {
    employee_code: "10376",
    register_date: "2026-11-09",
    tour_request_id: "6a3bb7c3-b620-43be-9fba-1f2498e087b0",
  },
  {
    employee_code: "10376",
    register_date: "2026-11-10",
    tour_request_id: "e546a166-1a1d-4655-8a5a-c6ebc6ff195f",
  },
];

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const indus = sb.schema("indus_one");

function remarkFromTour(t) {
  const loc = String(t?.location || t?.destination || "").trim();
  const reason = String(t?.reason || t?.purpose || t?.remarks || "").trim();
  if (loc && reason) return `${loc} — ${reason}`;
  return loc || reason || null;
}

async function balance(code) {
  const { data, error } = await indus.rpc("get_comp_off_available_balance", {
    p_employee_code: code,
  });
  if (error) throw error;
  return Number(data || 0);
}

async function creditFor(code, date) {
  const { data, error } = await indus.rpc("fetch_comp_off_credit_ledger", {
    p_employee_code: code,
    p_year: 2026,
  });
  if (error) throw error;
  return (data || []).filter((r) => String(r.earned_date).slice(0, 10) === date);
}

async function main() {
  const codes = [...new Set(TARGETS.map((t) => t.employee_code))];
  const before = {};
  for (const code of codes) before[code] = await balance(code);
  console.log("BEFORE balances", before);

  const results = [];
  for (const target of TARGETS) {
    const { data: tour, error: tourErr } = await indus
      .from("admin_tour_requests")
      .select("id,employee_code,from_date,to_date,status,location,reason,remarks")
      .eq("id", target.tour_request_id)
      .maybeSingle();
    if (tourErr) throw tourErr;
    if (!tour || String(tour.status).toLowerCase() !== "approved") {
      throw new Error(`Approved tour missing for ${target.employee_code} ${target.register_date}`);
    }
    if (String(tour.employee_code).trim().toUpperCase() !== target.employee_code) {
      throw new Error(`Tour employee mismatch for ${target.tour_request_id}`);
    }

    const { data: reg, error: regErr } = await sb
      .from("admin_attendance_register")
      .select("id,employee_code,register_date,mark,mark_source,tour_request_id,mark_remark")
      .eq("employee_code", target.employee_code)
      .eq("register_date", target.register_date)
      .maybeSingle();
    if (regErr) throw regErr;
    if (!reg) throw new Error(`Register row missing ${target.employee_code} ${target.register_date}`);
    if (String(reg.mark).trim() !== "NH/PH" && String(reg.mark).trim() !== "NHPH") {
      throw new Error(
        `Expected NH/PH for ${target.employee_code} ${target.register_date}, got ${reg.mark}`
      );
    }

    const existingCredits = await creditFor(target.employee_code, target.register_date);
    const active = existingCredits.filter((c) => c.status !== "revoked");
    if (active.length > 1) {
      throw new Error(`Duplicate credits already exist for ${target.employee_code} ${target.register_date}`);
    }

    const remark = remarkFromTour(tour);
    const { error: updErr } = await sb
      .from("admin_attendance_register")
      .update({
        tour_request_id: target.tour_request_id,
        mark_remark: remark,
        // preserve mark / mark_source
        updated_at: new Date().toISOString(),
      })
      .eq("id", reg.id)
      .eq("mark", reg.mark);
    if (updErr) throw updErr;

    // Trigger should earn; poll ledger briefly.
    let credits = await creditFor(target.employee_code, target.register_date);
    let activeAfter = credits.filter((c) => c.status !== "revoked");
    if (!activeAfter.length) {
      // Fallback: SECURITY DEFINER earn via SQL function if exposed — try rpc name.
      const { error: earnErr } = await indus.rpc("comp_off_earn_for_tour_weekoff_cell", {
        p_register_id: reg.id,
        p_employee_code: target.employee_code,
        p_register_date: target.register_date,
        p_mark: "NH/PH",
        p_tour_request_id: target.tour_request_id,
      });
      if (earnErr) {
        console.warn("earn rpc unavailable or failed:", earnErr.message);
      }
      credits = await creditFor(target.employee_code, target.register_date);
      activeAfter = credits.filter((c) => c.status !== "revoked");
    }

    if (activeAfter.length !== 1) {
      throw new Error(
        `Expected exactly 1 credit for ${target.employee_code} ${target.register_date}, got ${activeAfter.length}`
      );
    }
    const credit = activeAfter[0];
    if (Number(credit.credit_amount) !== 1) {
      throw new Error(`Credit amount not 1 for ${target.employee_code} ${target.register_date}`);
    }

    const { data: regAfter, error: regAfterErr } = await sb
      .from("admin_attendance_register")
      .select("mark,mark_source,tour_request_id,mark_remark")
      .eq("id", reg.id)
      .single();
    if (regAfterErr) throw regAfterErr;

    results.push({
      employee_code: target.employee_code,
      register_date: target.register_date,
      mark_preserved: regAfter.mark,
      mark_source: regAfter.mark_source,
      tour_request_id: regAfter.tour_request_id,
      credit_id: credit.id,
      display_status: credit.display_status,
      remaining_amount: credit.remaining_amount,
      already_had_credit: active.length === 1,
    });
  }

  const after = {};
  for (const code of codes) after[code] = await balance(code);
  console.log("REPAIRED", JSON.stringify(results, null, 2));
  console.log("AFTER balances", after);
  console.log("DELTA", Object.fromEntries(codes.map((c) => [c, after[c] - before[c]])));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
