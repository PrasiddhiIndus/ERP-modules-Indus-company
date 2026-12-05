/**
 * Create two staging logins on indus-erp-staging only.
 * Never call this with a production service_role key.
 *
 *   STAGING_SUPABASE_SERVICE_ROLE_KEY=... npm run staging:users
 */
import { createClient } from '@supabase/supabase-js';

const STAGING_URL = 'https://qpxytpicoledzeekpfjj.supabase.co';
const FORBIDDEN = ['wbyzhknaqcjqqtwopupl', 'xjzhlbpgnpcmbdlufhwo'];

const USERS = [
  {
    email: 'staging.admin@indus-erp.in',
    password: process.env.STAGING_ADMIN_PASSWORD || 'StagingAdmin@2026',
    username: 'staging.admin',
    role: 'super_admin_pro',
    team: 'admin',
  },
  {
    email: 'staging.tester@indus-erp.in',
    password: process.env.STAGING_STAFF_PASSWORD || 'StagingTest@2026',
    username: 'staging.tester',
    role: 'admin',
    team: 'admin',
  },
];

const serviceKey = String(process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();
if (!serviceKey) {
  console.error('Missing STAGING_SUPABASE_SERVICE_ROLE_KEY from project qpxytpicoledzeekpfjj.');
  process.exit(1);
}
for (const ref of FORBIDDEN) {
  if (serviceKey.includes(ref)) {
    console.error(`ABORT: key looks like ${ref}. Production was not changed.`);
    process.exit(1);
  }
}

const admin = createClient(STAGING_URL, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function findUser(email) {
  let page = 1;
  while (page <= 10) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users || [];
    const hit = users.find((u) => String(u.email || '').toLowerCase() === email);
    if (hit) return hit;
    if (users.length < 200) return null;
    page += 1;
  }
  return null;
}

async function upsertProfile(user, spec) {
  const payload = {
    id: user.id,
    email: spec.email,
    username: spec.username,
    team: spec.team,
    role: spec.role,
    allowed_modules: [
      'marketing', 'admin', 'billing', 'settings', 'hr', 'operations', 'projects',
      'commercialMt', 'commercialRm', 'finance', 'procurement', 'amc', 'compliance',
      'fireTender', 'itIs', 'tracking', 'indusLms',
    ],
  };
  const { error } = await admin.from('profiles').upsert(payload, { onConflict: 'id' });
  if (error) {
    console.warn(`Auth user ready, profile not saved (${spec.email}): ${error.message}`);
    return;
  }
  console.log('Profile saved:', spec.email);
}

async function main() {
  for (const spec of USERS) {
    let user = await findUser(spec.email);
    if (user) {
      const { data, error } = await admin.auth.admin.updateUserById(user.id, {
        password: spec.password,
        email_confirm: true,
        user_metadata: { role: spec.role, team: spec.team },
      });
      if (error) throw error;
      user = data.user;
      console.log('Updated', spec.email, user.id);
    } else {
      const { data, error } = await admin.auth.admin.createUser({
        email: spec.email,
        password: spec.password,
        email_confirm: true,
        user_metadata: { role: spec.role, team: spec.team },
      });
      if (error) throw error;
      user = data.user;
      console.log('Created', spec.email, user.id);
    }
    await upsertProfile(user, spec);
  }
  console.log('Staging logins are ready on http://139.59.58.167:3001');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
