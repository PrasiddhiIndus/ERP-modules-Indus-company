#!/usr/bin/env bash
# Apply supabase/migrations to the STAGING database only.
# Files already recorded in public.erp_schema_migrations are skipped.
# Refuses the production project. Never pass the production database URL.
set -euo pipefail

if [ -z "${STAGING_DB_URL:-}" ]; then
  echo "ERROR: STAGING_DB_URL is empty"
  exit 1
fi
case "${STAGING_DB_URL}" in
  *wbyzhknaqcjqqtwopupl*|*xjzhlbpgnpcmbdlufhwo*)
    echo "ERROR: STAGING_DB_URL points at production or the retired database"
    exit 1
    ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
psql "${STAGING_DB_URL}" -v ON_ERROR_STOP=1 <<'SQL'
create table if not exists public.erp_schema_migrations (
  filename text primary key,
  applied_at timestamptz not null default now()
);
SQL

applied=0
skipped=0
for file in "${ROOT}"/supabase/migrations/*.sql; do
  [ -f "${file}" ] || continue
  name="$(basename "${file}")"
  case "${name}" in
    *[!A-Za-z0-9_.-]*) echo "ERROR: unexpected migration name ${name}"; exit 1 ;;
  esac
  already="$(psql "${STAGING_DB_URL}" -tAc "select 1 from public.erp_schema_migrations where filename = '${name}'" || true)"
  if [ "${already}" = "1" ]; then
    skipped=$((skipped + 1))
    continue
  fi
  echo "==> ${name}"
  psql "${STAGING_DB_URL}" -v ON_ERROR_STOP=1 -f "${file}"
  psql "${STAGING_DB_URL}" -v ON_ERROR_STOP=1 -c "insert into public.erp_schema_migrations (filename) values ('${name}')"
  applied=$((applied + 1))
done

echo "==> Staging migrations applied=${applied} already_present=${skipped}"
