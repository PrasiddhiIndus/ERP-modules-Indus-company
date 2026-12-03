/**
 * One-off: set six Employee Master names to the Nov 2026 payroll-file names.
 * Updates only when the current name still matches the checked value.
 */
import fs from "fs";
import { createClient } from "@supabase/supabase-js";

const env = fs.readFileSync(new URL("../.env.server", import.meta.url), "utf8");
function envVal(key) {
  const m = env.match(new RegExp("^" + key + "=(.*)$", "m"));
  if (!m) throw new Error("missing " + key);
  return m[1].trim().replace(/^["']|["']$/g, "");
}

const sb = createClient(envVal("SUPABASE_URL").replace(/\/$/, ""), envVal("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});

const CHANGES = [
  { code: "10133", from: "Ajeet Tomar", to: "Ajeet Kumar" },
  { code: "FTC-9", from: "Gopal Ram", to: "Gopal Sahu" },
  { code: "8108", from: "Bavle Siddharth", to: "Balve Siddharth" },
  { code: "8680", from: "Chandrakant Mali", to: "Chanrakant Mali" },
  { code: "FTC-44", from: "Pathan Mushtak", to: "Pathan Mustak Ahmed" },
  { code: "FTC-61", from: "Patanwadiay Rohan Vinubhai", to: "Patanwadiya Rohan" },
];

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const results = [];

for (const change of CHANGES) {
  const { data, error } = await sb
    .from("admin_ifsp_employee_master")
    .select("id, employee_code, full_name, status, user_id")
    .eq("employee_code", change.code);
  if (error) {
    results.push({ code: change.code, ok: false, error: error.message });
    continue;
  }
  if (!data || data.length !== 1) {
    results.push({ code: change.code, ok: false, error: `found ${data?.length || 0} rows` });
    continue;
  }
  const row = data[0];
  if (norm(row.full_name) !== norm(change.from)) {
    results.push({
      code: change.code,
      ok: false,
      error: "current name does not match",
      current: row.full_name,
    });
    continue;
  }
  const { error: updateError } = await sb
    .from("admin_ifsp_employee_master")
    .update({ full_name: change.to, updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("full_name", row.full_name);
  if (updateError) {
    results.push({ code: change.code, ok: false, error: updateError.message });
    continue;
  }
  const { data: after, error: readError } = await sb
    .from("admin_ifsp_employee_master")
    .select("employee_code, full_name")
    .eq("id", row.id)
    .single();
  results.push({
    code: change.code,
    ok: !readError && after?.full_name === change.to,
    from: row.full_name,
    to: after?.full_name || null,
    error: readError?.message || null,
  });
}

console.log(JSON.stringify(results, null, 2));
