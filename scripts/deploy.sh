#!/usr/bin/env bash
# Production deploy (DigitalOcean). Run on the server only:
#   cd /root/indus-erp && bash scripts/deploy.sh
# No `-x`: tracing would expand secret assignments into deploy logs.
set -euo pipefail

REPO_DIR="${REPO_DIR:-/root/indus-erp}"
# Must match nginx: root /var/www/indus-erp/dist;
APP_DIR="${APP_DIR:-/var/www/indus-erp/dist}"
BRANCH="${BRANCH:-main}"
PM2_NAME="${PM2_NAME:-indus-erp}"
LEGACY_PM2_NAME="indus-erp-backend"
PROD_PROJECT_REF="wbyzhknaqcjqqtwopupl"
STAGING_PROJECT_REF="xjzhlbpgnpcmbdlufhwo"
EXPECTED_SUPABASE_URL="https://${PROD_PROJECT_REF}.supabase.co"
# Production allows the live origin only — no localhost.
# Apex + www: nginx serves both hosts; browser POSTs from www send Origin: https://www.…
EXPECTED_CORS="https://indus-erp.in,https://www.indus-erp.in"

echo "==> Deploy production REPO_DIR=${REPO_DIR} APP_DIR=${APP_DIR} pm2=${PM2_NAME}"

cd "${REPO_DIR}"

# Private repo: anonymous HTTPS fetch fails, so pin origin to the SSH deploy-key remote.
REPO_URL="${REPO_URL:-git@github.com:PrasiddhiIndus/ERP-modules-Indus-company.git}"
mkdir -p ~/.ssh && chmod 700 ~/.ssh
touch ~/.ssh/known_hosts && chmod 600 ~/.ssh/known_hosts
# Refresh GitHub host keys every run so a stale entry can never block the fetch.
ssh-keygen -R github.com >/dev/null 2>&1 || true
ssh-keyscan -t rsa,ecdsa,ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null || true
git remote set-url origin "${REPO_URL}"
echo "==> origin=$(git remote get-url origin)"

if ! git ls-remote origin >/dev/null 2>&1; then
  echo "ERROR: cannot read the private repository from this server."
  echo "One-time fix:  ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N '' -C indus-erp-deploy"
  echo "               cat ~/.ssh/id_ed25519.pub"
  echo "Add that key at GitHub -> Settings -> Deploy keys (write access OFF)."
  exit 1
fi

git fetch origin "${BRANCH}"
git checkout -B "${BRANCH}" "origin/${BRANCH}"
git reset --hard "origin/${BRANCH}"

if [ ! -f .env.server ]; then
  if [ -f .env.server.example ]; then
    echo "==> Creating .env.server from example"
    cp .env.server.example .env.server
  else
    echo "ERROR: .env.server missing"
    exit 1
  fi
fi

# Strip staging pin
sed -i '/^ERP_ENV[[:space:]]*=[[:space:]]*staging/d' .env.server || true

CURRENT_URL="$(grep -E '^SUPABASE_URL=' .env.server | tail -1 | cut -d= -f2- | tr -d '[:space:]\"' || true)"
TARGET_URL="${PROD_SUPABASE_URL:-${EXPECTED_SUPABASE_URL}}"
if [ -z "${CURRENT_URL}" ] || ! echo "${CURRENT_URL}" | grep -q "${PROD_PROJECT_REF}"; then
  if echo "${TARGET_URL}" | grep -Eq 'xjzhlbpgnpcmbdlufhwo|qpxytpicoledzeekpfjj'; then
    echo "ERROR: PROD_SUPABASE_URL points at staging"
    exit 1
  fi
  echo "==> Pin SUPABASE_URL -> ${TARGET_URL}"
  sed -i '/^SUPABASE_URL=/d' .env.server
  echo "SUPABASE_URL=${TARGET_URL}" >> .env.server
fi

# Prefer CI secret when present; otherwise keep existing .env.server value.
if [ -n "${PROD_SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  echo "==> Writing SUPABASE_SERVICE_ROLE_KEY from PROD_SUPABASE_SERVICE_ROLE_KEY secret"
  sed -i '/^SUPABASE_SERVICE_ROLE_KEY=/d' .env.server
  echo "SUPABASE_SERVICE_ROLE_KEY=${PROD_SUPABASE_SERVICE_ROLE_KEY}" >> .env.server
fi

CURRENT_SRK="$(grep -E '^SUPABASE_SERVICE_ROLE_KEY=' .env.server | tail -1 | cut -d= -f2- | tr -d '[:space:]\"' || true)"

# Never seed this key from the committed .env.server.example — that template is public.

if [ -z "${CURRENT_SRK}" ] || [ "${#CURRENT_SRK}" -lt 40 ]; then
  echo "WARNING: SUPABASE_SERVICE_ROLE_KEY still missing — deploy continues; Raw Attendance Sync may 401"
  echo "         Set GitHub secret PROD_SUPABASE_SERVICE_ROLE_KEY for project ${PROD_PROJECT_REF}"
else
  # Validate key is service_role for the production project (reject staging / anon keys).
  set +e
  SRK_CHECK="$(
    CURRENT_SRK="${CURRENT_SRK}" PROD_PROJECT_REF="${PROD_PROJECT_REF}" node --input-type=module -e '
const key = String(process.env.CURRENT_SRK || "").trim();
const expected = String(process.env.PROD_PROJECT_REF || "").trim();
if (key.startsWith("sb_secret_")) {
  console.log("ok:new_secret_key");
  process.exit(0);
}
const parts = key.split(".");
if (parts.length < 2) {
  console.error("not_a_jwt");
  process.exit(2);
}
let payload;
try {
  payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
} catch {
  console.error("unreadable_jwt");
  process.exit(2);
}
if (payload?.role !== "service_role") {
  console.error(`wrong_role:${payload?.role || "none"}`);
  process.exit(3);
}
const ref = String(payload?.ref || "").trim();
if (ref && expected && ref !== expected) {
  console.error(`project_mismatch:${ref}`);
  process.exit(4);
}
console.log(`ok:${ref || "no_ref"}`);
' 2>&1
  )"
  SRK_RC=$?
  set -e
  if [ "${SRK_RC}" != "0" ]; then
    echo "WARNING: SUPABASE_SERVICE_ROLE_KEY failed validation (${SRK_CHECK}). Deploy continues."
    echo "         Fix GitHub secret PROD_SUPABASE_SERVICE_ROLE_KEY for project ${PROD_PROJECT_REF}"
  else
    echo "==> Service role key check: ${SRK_CHECK}"
  fi
fi
# Ensure API can validate JWTs with the same anon key as the website build.
if [ -n "${VITE_SUPABASE_ANON_KEY:-}" ]; then
  sed -i '/^SUPABASE_ANON_KEY=/d' .env.server || true
  sed -i '/^VITE_SUPABASE_ANON_KEY=/d' .env.server || true
  echo "SUPABASE_ANON_KEY=${VITE_SUPABASE_ANON_KEY}" >> .env.server
  echo "VITE_SUPABASE_ANON_KEY=${VITE_SUPABASE_ANON_KEY}" >> .env.server
fi
if [ -n "${VITE_SUPABASE_URL:-}" ]; then
  sed -i '/^VITE_SUPABASE_URL=/d' .env.server || true
  echo "VITE_SUPABASE_URL=${VITE_SUPABASE_URL}" >> .env.server
fi

# Strip dev origins from production but keep any other origin the operator configured.
CURRENT_CORS="$(grep -E '^CORS_ORIGINS=' .env.server | tail -1 | cut -d= -f2- | tr -d '[:space:]\"' || true)"
CLEANED_CORS="$(printf '%s' "${CURRENT_CORS}" | tr ',' '\n' \
  | grep -v -E '^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?$' \
  | grep -v '^$' | paste -sd, - || true)"
if [ -z "${CLEANED_CORS}" ] || ! echo "${CLEANED_CORS}" | grep -qi 'indus-erp\.in'; then
  CLEANED_CORS="${EXPECTED_CORS}"
fi
if [ "${CLEANED_CORS}" != "${CURRENT_CORS}" ]; then
  echo "==> Pin CORS_ORIGINS -> ${CLEANED_CORS}"
  sed -i '/^CORS_ORIGINS=/d' .env.server
  echo "CORS_ORIGINS=${CLEANED_CORS}" >> .env.server
fi

# Production runtime: strict CORS, minimal /api/health, /api/debug/* returns 404.
sed -i '/^NODE_ENV=/d' .env.server || true
echo "NODE_ENV=production" >> .env.server

# nginx proxies https://indus-erp.in/api -> 127.0.0.1:8787. Staging must use 4001.
sed -i '/^SERVER_PORT=/d' .env.server || true
sed -i '/^PORT=/d' .env.server || true
echo "SERVER_PORT=8787" >> .env.server
echo "PORT=8787" >> .env.server
API_PORT=8787

# Personal-letter greeting templates (birthday/anniversary) must exist for the 08:00 IST job.
if [ ! -d "public/templates/personal-letters/birthday" ] || [ -z "$(ls -A public/templates/personal-letters/birthday/*.jpg 2>/dev/null || true)" ]; then
  echo "WARNING: public/templates/personal-letters/birthday/*.jpg missing — personal letter cards cannot generate on this host"
fi
if [ ! -d "public/templates/personal-letters/anniversary" ] || [ -z "$(ls -A public/templates/personal-letters/anniversary/*.jpg 2>/dev/null || true)" ]; then
  echo "WARNING: public/templates/personal-letters/anniversary/*.jpg missing — personal letter cards cannot generate on this host"
fi

echo "==> npm ci"
npm ci

# CI builds the frontend on the runner and ships dist/ ahead of this script, because
# Vite exhausts this droplet's RAM and gets OOM-killed (exit 137). Building locally is
# the fallback for manual runs, with a capped heap so GC runs before the kernel steps in.
if [ -n "${PREBUILT_DIST:-}" ] && [ -f "${PREBUILT_DIST}/index.html" ]; then
  echo "==> Using prebuilt frontend from ${PREBUILT_DIST}"
  rm -rf dist
  mkdir -p dist
  rsync -a "${PREBUILT_DIST}/" dist/
else
  echo "==> npm run build"
  NODE_OPTIONS="--max-old-space-size=${NODE_HEAP_MB:-2048}" npm run build
fi

test -f dist/index.html

mkdir -p "${APP_DIR}"
echo "==> rsync dist -> ${APP_DIR}"
# Keep the previous build's hashed /assets files. Tabs opened before this deploy still
# lazy-load the old chunk names; deleting them made those imports fail (and, with an SPA
# fallback on /assets, come back as text/html: "Failed to load module script").
rsync -a --delete --exclude 'assets/' dist/ "${APP_DIR}/"
mkdir -p "${APP_DIR}/assets"
rsync -a dist/assets/ "${APP_DIR}/assets/"
# Old hashed chunks are pruned after 14 days, long after any open tab has reloaded.
find "${APP_DIR}/assets" -type f -mtime +14 -delete 2>/dev/null || true
echo "==> Frontend live at ${APP_DIR}"
# A missing hashed asset must be a 404, never index.html served as JavaScript.
ASSET_PROBE_TYPE="$(curl -s -o /dev/null -w '%{http_code} %{content_type}' \
  "http://127.0.0.1/assets/__deploy_probe_missing__.js" -H "Host: ${PUBLIC_HOST:-indus-erp.in}" 2>/dev/null || true)"
case "${ASSET_PROBE_TYPE}" in
  *text/html*)
    echo "WARNING: nginx serves index.html for missing /assets/*.js (${ASSET_PROBE_TYPE})."
    echo "         Add the 'location /assets/ { try_files \$uri =404; }' block from"
    echo "         scripts/nginx-production-cache-snippet.conf, then: nginx -t && systemctl reload nginx"
    ;;
esac
echo "==> Reminder: nginx must not long-cache index.html (see scripts/nginx-production-cache-snippet.conf)"

pids_listening_on() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltnp "sport = :${port}" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | sort -u
  elif command -v lsof >/dev/null 2>&1; then
    lsof -t -iTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true
  elif command -v fuser >/dev/null 2>&1; then
    fuser "${port}/tcp" 2>/dev/null | tr -s ' \t' '\n' | grep -E '^[0-9]+$' || true
  fi
}

staging_pm2_pid() {
  pm2 pid indus-erp-staging 2>/dev/null | tr -d '[:space:]' || true
}

staging_pm2_cwd() {
  pm2 jlist 2>/dev/null | node -e '
    let raw=""; process.stdin.on("data", d => raw += d); process.stdin.on("end", () => {
      try {
        const list = JSON.parse(raw || "[]");
        const p = list.find(x => x && x.name === "indus-erp-staging");
        const cwd = p && p.pm2_env && p.pm2_env.pm_cwd;
        if (cwd) process.stdout.write(String(cwd));
      } catch (_) {}
    });
  ' || true
}

move_staging_off_production_port() {
  local cwd staging_env
  cwd="$(staging_pm2_cwd)"
  if [ -n "${cwd}" ]; then
    staging_env="${cwd}/.env.server"
  elif [ -f /var/www/indus-erp-staging/.env.server ] || [ -d /var/www/indus-erp-staging ]; then
    staging_env="/var/www/indus-erp-staging/.env.server"
  else
    staging_env="/root/indus-erp-staging/.env.server"
  fi
  echo "==> Staging is bound to production port ${API_PORT}; pinning ${staging_env} to 4001"
  mkdir -p "$(dirname "${staging_env}")"
  touch "${staging_env}"
  sed -i '/^SERVER_PORT=/d' "${staging_env}" || true
  sed -i '/^PORT=/d' "${staging_env}" || true
  echo "SERVER_PORT=4001" >> "${staging_env}"
  echo "PORT=4001" >> "${staging_env}"
  grep -qiE '^ERP_ENV=' "${staging_env}" || echo "ERP_ENV=staging" >> "${staging_env}"
  pm2 restart indus-erp-staging --update-env >/dev/null 2>&1 || true
  sleep 2
}

# Stop production API (and the old duplicate name). Staging stays up on 4001.
pm2 stop "${PM2_NAME}" >/dev/null 2>&1 || true
pm2 delete "${LEGACY_PM2_NAME}" >/dev/null 2>&1 || true
pm2 delete "${PM2_NAME}" >/dev/null 2>&1 || true

echo "==> Freeing port ${API_PORT} for production API"
for i in $(seq 1 15); do
  leftover="$(pids_listening_on "${API_PORT}" || true)"
  if [ -z "${leftover}" ]; then
    echo "==> Port ${API_PORT} is free"
    break
  fi
  stg="$(staging_pm2_pid)"
  for pid in ${leftover}; do
    [ -n "${pid}" ] || continue
    if [ -n "${stg}" ] && [ "${pid}" = "${stg}" ]; then
      move_staging_off_production_port
      continue
    fi
    echo "==> Stopping leftover PID ${pid} on port ${API_PORT}"
    if [ "${i}" -ge 8 ]; then
      kill -9 "${pid}" 2>/dev/null || true
    else
      kill -TERM "${pid}" 2>/dev/null || true
    fi
  done
  sleep 1
done

still_there="$(pids_listening_on "${API_PORT}" || true)"
if [ -n "${still_there}" ]; then
  echo "ERROR: port ${API_PORT} still in use by PID(s): ${still_there}"
  ss -ltnp "sport = :${API_PORT}" 2>/dev/null || true
  echo "Staging must use SERVER_PORT=4001. Production nginx expects 8787."
  exit 1
fi

# Always run API from git repo cwd (not static nginx folder)
pm2 start "${REPO_DIR}/server/index.js" --name "${PM2_NAME}" --cwd "${REPO_DIR}" --update-env
pm2 save

HEALTH_URL="http://127.0.0.1:${API_PORT}/api/health"

echo "==> Health check ${HEALTH_URL}"
ok=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  if curl -sf --max-time 8 "${HEALTH_URL}" >/tmp/indus-health.json 2>/dev/null; then
    echo "==> Health OK attempt ${i}"
    cat /tmp/indus-health.json || true
    ok=1
    break
  fi
  echo "==> Health wait ${i}/10"
done

pm2 status || true

if [ "${ok}" != "1" ]; then
  echo "ERROR: API health failed — frontend is deployed but API is down"
  pm2 logs "${PM2_NAME}" --lines 40 --nostream || true
  exit 1
fi

SERVICE_ROLE_STATUS="$(node -e 'const j=require("/tmp/indus-health.json"); process.stdout.write(String(j.service_role_key||""))' 2>/dev/null || true)"
SERVICE_ROLE_DIAG="$(node -e 'const j=require("/tmp/indus-health.json"); process.stdout.write(String(j.service_role_diagnosis||""))' 2>/dev/null || true)"
if [ "${SERVICE_ROLE_STATUS}" != "ok" ]; then
  echo "WARNING: Production API service_role_key is '${SERVICE_ROLE_STATUS}' (diagnosis=${SERVICE_ROLE_DIAG})."
  echo "         Raw Attendance Sync may 401 until PROD_SUPABASE_SERVICE_ROLE_KEY is set and PM2 restarted."
  pm2 logs "${PM2_NAME}" --lines 20 --nostream || true
else
  echo "==> Production deploy finished (service_role_key=ok)"
fi

echo "==> Production deploy finished"
