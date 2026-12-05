#!/usr/bin/env bash
# Staging deploy (DigitalOcean). Does not touch production pm2, port 8787, or indus-erp.in.
#   ERP_ENV=staging  API 127.0.0.1:4001  site http://139.59.58.167:3001
#   Database: qpxytpicoledzeekpfjj only.
set -euo pipefail

REPO_DIR="${REPO_DIR:-/root/indus-erp-staging}"
APP_DIR="${APP_DIR:-/var/www/staging-erp}"
BRANCH="${BRANCH:-staging}"
PM2_NAME="${PM2_NAME:-indus-erp-staging}"
API_PORT=4001
STAGING_PROJECT_REF="qpxytpicoledzeekpfjj"
PROD_PROJECT_REF="wbyzhknaqcjqqtwopupl"
RETIRED_STAGING_REF="xjzhlbpgnpcmbdlufhwo"
PUBLIC_ORIGIN="${STAGING_PUBLIC_ORIGIN:-http://139.59.58.167:3001}"
REPO_URL="${REPO_URL:-git@github.com:Indusfire/ERP-modules-Indus-company.git}"

echo "==> Deploy staging REPO_DIR=${REPO_DIR} APP_DIR=${APP_DIR} pm2=${PM2_NAME} port=${API_PORT}"

mkdir -p ~/.ssh && chmod 700 ~/.ssh
touch ~/.ssh/known_hosts && chmod 600 ~/.ssh/known_hosts
ssh-keygen -R github.com >/dev/null 2>&1 || true
ssh-keyscan -t rsa,ecdsa,ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null || true

if [ ! -d "${REPO_DIR}/.git" ]; then
  echo "==> Cloning staging repo into ${REPO_DIR}"
  rm -rf "${REPO_DIR}"
  git clone --branch "${BRANCH}" --depth 1 "${REPO_URL}" "${REPO_DIR}"
fi

cd "${REPO_DIR}"
git remote set-url origin "${REPO_URL}"
if ! git ls-remote origin >/dev/null 2>&1; then
  echo "ERROR: this droplet cannot read ${REPO_URL}."
  echo "Add this server's ~/.ssh/id_ed25519.pub as a read-only deploy key on Indusfire/ERP-modules-Indus-company."
  exit 1
fi

git fetch origin "${BRANCH}"
git checkout -B "${BRANCH}" "origin/${BRANCH}"
git reset --hard "origin/${BRANCH}"

TARGET_URL="${STAGING_SUPABASE_URL:-${VITE_SUPABASE_URL:-}}"
if [ -z "${TARGET_URL}" ]; then
  echo "ERROR: STAGING_SUPABASE_URL is empty. Production was not changed."
  exit 1
fi
if echo "${TARGET_URL}" | grep -q "${PROD_PROJECT_REF}"; then
  echo "ERROR: refusing to point staging at production Supabase ${PROD_PROJECT_REF}"
  exit 1
fi
if echo "${TARGET_URL}" | grep -q "${RETIRED_STAGING_REF}"; then
  echo "ERROR: refusing retired staging project ${RETIRED_STAGING_REF}"
  exit 1
fi
if ! echo "${TARGET_URL}" | grep -q "${STAGING_PROJECT_REF}"; then
  echo "ERROR: staging URL must be https://${STAGING_PROJECT_REF}.supabase.co"
  exit 1
fi

umask 077
cat > .env.server <<EOF
ERP_ENV=staging
NODE_ENV=production
SERVER_PORT=${API_PORT}
PORT=${API_PORT}
SUPABASE_URL=${TARGET_URL}
VITE_SUPABASE_URL=${TARGET_URL}
SUPABASE_ANON_KEY=${STAGING_SUPABASE_ANON_KEY:-${VITE_SUPABASE_ANON_KEY:-}}
VITE_SUPABASE_ANON_KEY=${STAGING_SUPABASE_ANON_KEY:-${VITE_SUPABASE_ANON_KEY:-}}
SUPABASE_SERVICE_ROLE_KEY=${STAGING_SUPABASE_SERVICE_ROLE_KEY:-}
CORS_ORIGINS=${PUBLIC_ORIGIN}
EOF
chmod 600 .env.server

if [ -n "${PREBUILT_DIST:-}" ] && [ -f "${PREBUILT_DIST}/index.html" ]; then
  echo "==> Using prebuilt frontend from ${PREBUILT_DIST}"
  rm -rf dist
  mkdir -p dist
  rsync -a "${PREBUILT_DIST}/" dist/
else
  echo "==> npm ci && build (fallback)"
  npm ci
  NODE_OPTIONS="--max-old-space-size=${NODE_HEAP_MB:-2048}" npm run build
fi

test -f dist/index.html
mkdir -p "${APP_DIR}"
rsync -a --delete dist/ "${APP_DIR}/"

echo "==> npm ci (API dependencies)"
npm ci

if [ -f scripts/nginx-staging-erp.conf ] && [ ! -e /etc/nginx/sites-enabled/staging-erp ]; then
  cp scripts/nginx-staging-erp.conf /etc/nginx/sites-available/staging-erp
  ln -sf /etc/nginx/sites-available/staging-erp /etc/nginx/sites-enabled/staging-erp
  nginx -t && systemctl reload nginx
fi

# Restart only the staging process. Never stop indus-erp (production).
pm2 delete "${PM2_NAME}" >/dev/null 2>&1 || true
pm2 start "${REPO_DIR}/server/index.js" --name "${PM2_NAME}" --cwd "${REPO_DIR}" --update-env
pm2 save

HEALTH_URL="http://127.0.0.1:${API_PORT}/api/health"
echo "==> Health check ${HEALTH_URL}"
ok=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  if curl -sf --max-time 8 "${HEALTH_URL}" >/tmp/indus-staging-health.json 2>/dev/null; then
    echo "==> Staging health OK attempt ${i}"
    cat /tmp/indus-staging-health.json || true
    ok=1
    break
  fi
  echo "==> Health wait ${i}/10"
done

if [ "${ok}" != "1" ]; then
  echo "ERROR: staging API health failed. Production was not changed."
  pm2 logs "${PM2_NAME}" --lines 40 --nostream || true
  exit 1
fi

echo "==> Staging deploy finished ${PUBLIC_ORIGIN}"
