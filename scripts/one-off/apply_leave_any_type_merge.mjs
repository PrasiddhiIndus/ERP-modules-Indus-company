/**
 * Apply admin_attendance_leave_types_compatible → always true (any leave types may merge).
 * Uses service role via PostgREST isn't enough for DDL — requires database URL.
 *
 * Prefer: run supabase/migrations/20261130180000_leave_allow_any_type_merge.sql
 * in the Supabase SQL editor, or `supabase db push`.
 *
 * If DATABASE_URL / SUPABASE_DB_URL is set, this script applies it with `pg`.
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.server" });
dotenv.config();
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dbUrl =
  process.env.DATABASE_URL ||
  process.env.SUPABASE_DB_URL ||
  process.env.PROD_DATABASE_URL ||
  "";

const sqlPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../supabase/migrations/20261130180000_leave_allow_any_type_merge.sql"
);
const sql = fs.readFileSync(sqlPath, "utf8");

if (!dbUrl) {
  console.log("No DATABASE_URL — apply this SQL in Supabase SQL editor:\n");
  console.log(sql);
  process.exit(0);
}

const { default: pg } = await import("pg");
const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query(sql);
  console.log("Applied leave any-type merge migration.");
} finally {
  await client.end();
}
