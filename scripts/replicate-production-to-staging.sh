#!/usr/bin/env bash
# One-time copy of the production database INTO staging.
# Reads production. Writes only to staging. Requires REPLICATE_CONFIRM=yes.
#
#   REPLICATE_CONFIRM=yes \
#   PROD_DB_URL='postgresql://...wbyzhknaqcjqqtwopupl...' \
#   STAGING_DB_URL='postgresql://...staging-ref...' \
#   bash scripts/replicate-production-to-staging.sh
set -euo pipefail

if [ "${REPLICATE_CONFIRM:-}" != "yes" ]; then
  echo "Refusing to run. Set REPLICATE_CONFIRM=yes when you mean to replace the staging database."
  exit 1
fi
if [ -z "${PROD_DB_URL:-}" ] || [ -z "${STAGING_DB_URL:-}" ]; then
  echo "ERROR: PROD_DB_URL and STAGING_DB_URL are both required"
  exit 1
fi
case "${PROD_DB_URL}" in
  *wbyzhknaqcjqqtwopupl*) ;;
  *) echo "ERROR: PROD_DB_URL is not the production project"; exit 1 ;;
esac
case "${STAGING_DB_URL}" in
  *wbyzhknaqcjqqtwopupl*|*xjzhlbpgnpcmbdlufhwo*)
    echo "ERROR: STAGING_DB_URL must be a new staging project, not production"
    exit 1
    ;;
esac
if [ "${PROD_DB_URL}" = "${STAGING_DB_URL}" ]; then
  echo "ERROR: production and staging database URLs are the same"
  exit 1
fi

dump="$(mktemp -u /tmp/erp-prod-XXXXXX.dump)"
cleanup() { rm -f "${dump}"; }
trap cleanup EXIT

echo "==> Reading production (no writes)"
pg_dump "${PROD_DB_URL}" --no-owner --no-acl --format=custom --file="${dump}"

echo "==> Replacing staging database contents"
pg_restore --clean --if-exists --no-owner --no-acl --dbname="${STAGING_DB_URL}" "${dump}" || true

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
psql "${STAGING_DB_URL}" -v ON_ERROR_STOP=1 <<'SQL'
create table if not exists public.erp_schema_migrations (
  filename text primary key,
  applied_at timestamptz not null default now()
);
SQL
for file in "${ROOT}"/supabase/migrations/*.sql; do
  [ -f "${file}" ] || continue
  name="$(basename "${file}")"
  case "${name}" in
    *[!A-Za-z0-9_.-]*) echo "ERROR: unexpected migration name ${name}"; exit 1 ;;
  esac
  psql "${STAGING_DB_URL}" -v ON_ERROR_STOP=1 \
    -c "insert into public.erp_schema_migrations (filename) values ('${name}') on conflict (filename) do nothing"
done

echo "==> Staging now has a copy of production. Production was not modified."
echo "    Next: set the staging GitHub secrets and push the staging branch."
