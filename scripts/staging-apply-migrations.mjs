/**
 * Apply repo migrations to the staging database only.
 * Refuses production (wbyzhknaqcjqqtwopupl) and the retired staging project.
 *
 *   STAGING_DB_URL=postgresql://postgres:PASSWORD@db.qpxytpicoledzeekpfjj.supabase.co:5432/postgres
 *   npm run staging:schema
 */
import { spawnSync } from 'node:child_process';

const APPROVED = 'qpxytpicoledzeekpfjj';
const FORBIDDEN = ['wbyzhknaqcjqqtwopupl', 'xjzhlbpgnpcmbdlufhwo'];

const dbUrl = String(process.env.STAGING_DB_URL || '').trim();
if (!dbUrl) {
  console.error('Missing STAGING_DB_URL. Production was not changed.');
  console.error('Supabase → indus-erp-staging → Project Settings → Database → URI');
  process.exit(1);
}

for (const ref of FORBIDDEN) {
  if (dbUrl.includes(ref)) {
    console.error(`ABORT: STAGING_DB_URL points at ${ref}. Production was not changed.`);
    process.exit(1);
  }
}
if (!dbUrl.includes(APPROVED)) {
  console.error(`ABORT: STAGING_DB_URL must contain ${APPROVED}. Production was not changed.`);
  process.exit(1);
}

console.log(`Applying migrations to staging project ${APPROVED} only.`);
const result = spawnSync(
  'npx',
  ['supabase', 'db', 'push', '--yes', `--remote=${dbUrl}`],
  { stdio: 'inherit', shell: true }
);
process.exit(result.status ?? 1);
