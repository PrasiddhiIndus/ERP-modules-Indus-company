#!/usr/bin/env bash
# Staging deploy on the DigitalOcean droplet. Does not touch production.
# Production stays at /root/indus-erp, port 8787, https://indus-erp.in
# Staging is /root/indus-erp-staging, API port 4001, site http://139.59.58.167:3001
set -euo pipefail

PROD_PROJECT_REF="wbyzhknaqcjqqtwopupl"
RETIRED_PROJECT_REF="xjzhlbpgnpcmbdlufhwo"
REPO_DIR="${STAGING_REPO_DIR:-/root/indus-erp-staging}"
APP_DIR="${STAGING_APP_DIR:-/var/www/staging-erp}"
PM2_NAME="indus-erp-staging"
API_PORT=4001
PUBLIC_URL="${STAGING_PUBLIC_URL:-http://139.59.58.167:3001}"
SRC="${STAGING_SRC:-}"
DIST_TAR="${STAGING_DIST_TAR:-}"

echo "==> Deploy staging REPO_DIR=${REPO_DIR} APP_DIR=${APP_DIR} pm2=${PM2_NAME}"

if [ -z "${STAGING_SUPABASE_URL:-}" ] || [ -z "${STAGING_SUPABASE_ANON_KEY:-}" ] || [ -z "${STAGING_SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  echo "ERROR: staging Supabase URL, anon key, and service role key are required"
  exit 1
fi
case "${STAGING_SUPABASE_URL}" in
  *"${PROD_PROJECT_REF}"*|*${RETIRED_PROJECT_REF}*)
    echo "ERROR: refusing to point staging at production or the retired database"
    exit 1
    ;;
esac

if [ -n "${SRC}" ]; then
  mkdir -p "${REPO_DIR}"
  rsync -a --delete \
    --exclude node_modules \
    --exclude .env.server \
    "${SRC}/" "${REPO_DIR}/"
fi

cd "${REPO_DIR}"

if [ -n "${DIST_TAR}" ] && [ -f "${DIST_TAR}" ]; then
  rm -rf dist
  mkdir -p dist
  tar -xzf "${DIST_TAR}" -C dist
fi
test -f dist/index.html

umask 077
cat > .env.server <<EOF
ERP_ENV=staging
NODE_ENV=production
SERVER_PORT=${API_PORT}
PORT=${API_PORT}
SUPABASE_URL=${STAGING_SUPABASE_URL}
SUPABASE_SERVICE_ROLE_KEY=${STAGING_SUPABASE_SERVICE_ROLE_KEY}
SUPABASE_ANON_KEY=${STAGING_SUPABASE_ANON_KEY}
VITE_SUPABASE_URL=${STAGING_SUPABASE_URL}
VITE_SUPABASE_ANON_KEY=${STAGING_SUPABASE_ANON_KEY}
ERP_PUBLIC_URL=${PUBLIC_URL}
CORS_ORIGINS=${PUBLIC_URL}
ADMIN_RECRUITMENT_AUTOMATION=off
ETIME_SYNC_CRON_ENABLED=false
PERSONAL_LETTER_CARDS=off
EOF
chmod 600 .env.server

echo "==> npm ci"
npm ci

mkdir -p "${APP_DIR}"
rsync -a --delete dist/ "${APP_DIR}/"
echo "==> Staging frontend at ${APP_DIR}"

if [ -f scripts/nginx-staging-erp.conf ] && [ -d /etc/nginx/sites-available ]; then
  cp scripts/nginx-staging-erp.conf /etc/nginx/sites-available/staging-erp
  ln -sfn /etc/nginx/sites-available/staging-erp /etc/nginx/sites-enabled/staging-erp
  if nginx -t; then
    systemctl reload nginx
    echo "==> nginx staging site reloaded"
  else
    echo "ERROR: nginx config test failed. Production site was not reloaded."
    exit 1
  fi
fi

pm2 delete "${PM2_NAME}" >/dev/null 2>&1 || true
pm2 start "${REPO_DIR}/server/index.js" --name "${PM2_NAME}" --cwd "${REPO_DIR}" --update-env
pm2 save

HEALTH_URL="http://127.0.0.1:${API_PORT}/api/health"
echo "==> Health check ${HEALTH_URL}"
ok=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  if curl -sf --max-time 8 "${HEALTH_URL}" >/tmp/indus-staging-health.json 2>/dev/null; then
    ok=1
    break
  fi
  echo "==> Health wait ${i}/10"
done

if [ "${ok}" != "1" ]; then
  echo "ERROR: staging API did not start. Production was not changed."
  pm2 logs "${PM2_NAME}" --lines 40 --nostream || true
  exit 1
fi

if grep -q "${PROD_PROJECT_REF}\|${RETIRED_PROJECT_REF}" /tmp/indus-staging-health.json; then
  echo "ERROR: staging API is not on its own database"
  cat /tmp/indus-staging-health.json || true
  exit 1
fi

echo "==> Staging deploy finished"
cat /tmp/indus-staging-health.json || true
echo "==> Open ${PUBLIC_URL}"
