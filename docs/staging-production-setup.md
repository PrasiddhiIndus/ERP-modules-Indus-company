# Staging and production

Production is https://indus-erp.in. It uses Supabase project `wbyzhknaqcjqqtwopupl`. A push to `main` deploys that site. This setup does not change that database.

Staging is the test site on the same DigitalOcean droplet: http://139.59.58.167:3001. It must use a **new** Supabase project under the `indus-erp-staging` organization. The retired project `xjzhlbpgnpcmbdlufhwo` is not used.

| | Staging | Production |
|---|---|---|
| Git branch | `staging` | `main` |
| Site | http://139.59.58.167:3001 | https://indus-erp.in |
| API on the droplet | port 4001, process `indus-erp-staging` | port 8787, process `indus-erp` |
| Database | new staging project | `wbyzhknaqcjqqtwopupl` |
| When it updates | push or merge into `staging` | merge `staging` into `main` |

## One-time: staging database

1. In Supabase, organization **indus-erp-staging**, create a project. Copy the project URL, anon key, and service_role key.
2. On your computer, with PostgreSQL client tools installed, copy production into that new project. This only reads production and writes to staging:

```bash
REPLICATE_CONFIRM=yes \
PROD_DB_URL='postgresql://postgres:PROD_PASSWORD@db.wbyzhknaqcjqqtwopupl.supabase.co:5432/postgres' \
STAGING_DB_URL='postgresql://postgres:STAGING_PASSWORD@db.YOUR_STAGING_REF.supabase.co:5432/postgres' \
bash scripts/replicate-production-to-staging.sh
```

The database password is Supabase → Project Settings → Database. Do not commit either URL.

## One-time: GitHub secrets

On the GitHub repository, open Settings → Environments → New environment → `staging`. Add:

| Secret | Value |
|---|---|
| `SERVER_HOST` | `139.59.58.167` |
| `SERVER_USER` | same user as production deploy (`root`) |
| `SERVER_SSH_KEY` | same private key production deploy already uses |
| `STAGING_SUPABASE_URL` | `https://YOUR_STAGING_REF.supabase.co` |
| `STAGING_SUPABASE_ANON_KEY` | staging anon key |
| `STAGING_SUPABASE_SERVICE_ROLE_KEY` | staging service_role key |
| `STAGING_DB_URL` | staging Postgres URL |
| `STAGING_QA_PASSWORD` | a password you choose, at least 8 characters |
| `STAGING_PUBLIC_URL` | `http://139.59.58.167:3001` |

Production secrets stay on the `production` environment. Do not put the staging URL or staging keys there.

## Two staging logins

After the first successful staging deploy, sign in at http://139.59.58.167:3001 with:

- `qa.one@staging.indus-erp.in`
- `qa.two@staging.indus-erp.in`

Both use the password in `STAGING_QA_PASSWORD`. They exist only in the staging project and are full test admins. They are not created in production.

## Everyday flow

1. Do the work on a feature branch.
2. Merge that branch into `staging`. GitHub deploys the test site and applies any **new** files in `supabase/migrations` to the staging database only.
3. Test at http://139.59.58.167:3001 with the two QA logins.
4. When the test is right, merge `staging` into `main`. That deploys https://indus-erp.in.

A database change is a new SQL file in `supabase/migrations`. Pushing `staging` applies it to staging. It is not applied to production by the staging deploy. Apply that same file to production only after the staging test passes and you are ready to release (Supabase SQL editor on the production project, or your usual production migration step). Production data is not overwritten by a staging deploy.

Staging turns off recruitment emails, attendance auto-sync, and personal-letter sending so a test copy cannot mail or punch the live company.
