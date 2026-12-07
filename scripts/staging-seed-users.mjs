/**
 * Create or refresh two staging-only logins.
 * Refuses the production Supabase project.
 *
 * Emails (password is STAGING_QA_PASSWORD, never stored in git):
 *   qa.one@staging.indus-erp.in
 *   qa.two@staging.indus-erp.in
 */
import { createClient } from '@supabase/supabase-js';

const PROD_REF = 'wbyzhknaqcjqqtwopupl';
const RETIRED_REF = 'xjzhlbpgnpcmbdlufhwo';
const USERS = [
  { email: 'qa.one@staging.indus-erp.in', username: 'Staging QA One', employee_code: 'STG-QA1' },
  { email: 'qa.two@staging.indus-erp.in', username: 'Staging QA Two', employee_code: 'STG-QA2' },
];

function projectRef(url) {
  const match = String(url || '').match(/https?:\/\/([^.]+)\.supabase\.co/i);
  return match ? match[1] : '';
}

const url = String(process.env.STAGING_SUPABASE_URL || '').replace(/\/+$/, '');
const serviceKey = String(process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();
const password = String(process.env.STAGING_QA_PASSWORD || '');
const ref = projectRef(url);

if (!url || !serviceKey || !password) {
  console.error('STAGING_SUPABASE_URL, STAGING_SUPABASE_SERVICE_ROLE_KEY, and STAGING_QA_PASSWORD are required.');
  process.exit(1);
}
if (ref === PROD_REF || ref === RETIRED_REF) {
  console.error('Refusing to create test logins on production or the retired database.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('STAGING_QA_PASSWORD must be at least 8 characters.');
  process.exit(1);
}

const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

async function findUser(email) {
  for (let page = 1; page <= 40; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const hit = (data?.users || []).find((user) => String(user.email || '').toLowerCase() === email);
    if (hit) return hit;
    if ((data?.users || []).length < 1000) return null;
  }
  return null;
}

for (const account of USERS) {
  const existing = await findUser(account.email);
  const metadata = { role: 'super_admin', username: account.username, full_name: account.username };
  let userId = existing?.id;
  if (existing) {
    const { error } = await admin.auth.admin.updateUserById(existing.id, {
      password,
      email_confirm: true,
      user_metadata: metadata,
      app_metadata: { role: 'super_admin' },
    });
    if (error) throw error;
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: account.email,
      password,
      email_confirm: true,
      user_metadata: metadata,
      app_metadata: { role: 'super_admin' },
    });
    if (error) throw error;
    userId = data.user?.id;
  }
  if (!userId) throw new Error(`No user id for ${account.email}`);
  const { error: profileError } = await admin.from('profiles').upsert(
    {
      id: userId,
      email: account.email,
      username: account.username,
      role: 'super_admin',
      team: 'staging',
      employee_code: account.employee_code,
    },
    { onConflict: 'id' }
  );
  if (profileError) {
    console.warn(`Login created for ${account.email}, profile row was not saved: ${profileError.message}`);
  } else {
    console.log(`Staging login ready: ${account.email}`);
  }
}

console.log('Password is the STAGING_QA_PASSWORD secret. It is not printed.');
