/**
 * Read-only export of Site Ledger for the P&L migration:
 *   node scripts/pnl-migration/export.mjs <output.json>
 * Runs scripts/pnl-migration/export.sql (SELECT only) with the linked Supabase CLI and writes its output byte for
 * byte (no shell redirection, which in Windows PowerShell would re-encode the file).
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { parseExport } from "./reconcile.mjs";

const out = process.argv[2];
if (!out) {
  console.error("Usage: node scripts/pnl-migration/export.mjs <output.json>");
  process.exit(1);
}
const r = spawnSync("supabase", ["db", "query", "--linked", "-f", "scripts/pnl-migration/export.sql"], { shell: true, maxBuffer: 256 * 1024 * 1024 });
if (r.status !== 0) {
  console.error(`Export failed: ${String(r.stderr || "").trim() || `exit ${r.status}`}`);
  process.exit(1);
}
const v = parseExport(r.stdout.toString("utf8"));
writeFileSync(out, r.stdout);
console.log(`Exported ${v.sites.length} sites, ${v.periods.length} months, ${v.exp_lines.length} non-zero expense lines to ${out}`);
