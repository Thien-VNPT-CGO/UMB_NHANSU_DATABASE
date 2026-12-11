#!/usr/bin/env bash
# Deploy ban VPS (nhanh vps). Chay tren VPS, khong push di dau.
# Domain: https://umbomilk-nhansu-diemdanh.duckdns.org/
#   /          -> cong nhan vien
#   /admin/    -> cong quan tri
#   /api/      -> backend API + Socket.IO
set -euo pipefail
cd "$(dirname "$0")/../.."

API_BASE="https://umbomilk-nhansu-diemdanh.duckdns.org/api"

echo "==> 1. Dong bo code moi nhat nhanh vps"
git fetch origin vps 2>/dev/null || true
git checkout -f vps 2>/dev/null || git checkout -f -B vps origin/vps
# reset --hard: bo thay doi do build sinh ra trong thu muc deploy (VD
# packages/shared/dist bi `npm run build:shared` ghi lai) de khong bi chan
# "local changes would be overwritten" -> prod ket o commit cu.
# File untracked nhu apps/backend/.env, data/ van duoc giu nguyen.
git reset --hard origin/vps

# Tu cap nhat watcher autodeploy neu da cai (thay doi logic retry trong
# deploy/autodeploy/autodeploy.sh). Ghi file tam roi mv de process dang chay
# van doc duoc file cu, lan cron sau moi dung ban moi.
if [ -f /opt/ubm/bin/autodeploy.sh ] && [ -f deploy/autodeploy/autodeploy.sh ]; then
  if sudo -n install -m 0755 deploy/autodeploy/autodeploy.sh /opt/ubm/bin/.autodeploy.sh.new 2>/dev/null; then
    sudo -n sed -i "s|^PROD_DIR=.*|PROD_DIR=\"$(pwd)\"|" /opt/ubm/bin/.autodeploy.sh.new 2>/dev/null || true
    sudo -n mv /opt/ubm/bin/.autodeploy.sh.new /opt/ubm/bin/autodeploy.sh 2>/dev/null || true
  fi
fi

echo "==> 2. Build 3 web tro ve API VPS (${API_BASE})"
export GIT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "")
node apps/backend/scripts/gen-version.cjs 2>/dev/null || true

# npm ci co the fail giua chung (ENOTEMPTY/ENOSPC) khi node_modules cu con sot
# lai. Lan dau that bai -> don sach node_modules cua root + moi workspace roi thu lai.
run_npm_ci() {
  if npm ci; then
    return 0
  fi
  echo "==> npm ci loi -> don node_modules cu (root + workspaces) va thu lai..."
  rm -rf node_modules apps/*/node_modules packages/*/node_modules
  npm ci
}

if [ ! -d "node_modules" ] || [ ! -f "node_modules/.bin/tsc" ]; then
  echo "==> Phat hien thieu node_modules tren VPS moi -> Dang chay npm ci..."
  run_npm_ci
  LOCK_HASH_FILE=".deploy-lock-hash"
  sha1sum package-lock.json | cut -d' ' -f1 > "$LOCK_HASH_FILE" 2>/dev/null || true
else
  # package-lock.json doi (them/bot dependency) => node_modules dang cu, phai
  # npm ci lai; neu khong build se fail kieu "Cannot find module 'leaflet'".
  LOCK_HASH_FILE=".deploy-lock-hash"
  CURRENT_HASH=$(sha1sum package-lock.json | cut -d' ' -f1)
  LAST_HASH=$(cat "$LOCK_HASH_FILE" 2>/dev/null || echo "")
  if [ "$CURRENT_HASH" != "$LAST_HASH" ]; then
    echo "==> package-lock.json da thay doi -> Dang chay npm ci..."
    run_npm_ci
    echo "$CURRENT_HASH" > "$LOCK_HASH_FILE"
  fi
fi

# Dam bao node_modules/.bin luon co mat trong PATH cho moi sub-script
export PATH="$(pwd)/node_modules/.bin:$PATH"

echo "==> Build @ubm/shared (1 lan)..."
npm run build:shared

# Build TUAN TU (backend truoc, roi tung web). VPS 3.8GB RAM: build backend
# song song voi 3 Vite de bi kernel kill (exit 137 / OOM). Gioi han heap V8
# de tsc/Vite GC som, tranh an het RAM + swap cua backend/postgres dang chay.
BUILD_NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=1536"
echo "==> Build backend (tuan tu)..."
NODE_OPTIONS="$BUILD_NODE_OPTIONS" npm run build:backend

# Sinh app-version 1 lan, roi build voi --ignore-scripts de KHONG chay lai
# prebuild cua admin/employee — prebuild cu build lai shared 2 lan nua, rat
# cham tren VPS 2 vCPU (~15-22 giay moi lan).
node apps/admin-web/scripts/gen-version.cjs
node apps/employee-web/scripts/gen-version.cjs

echo "==> Build admin-web..."
NODE_OPTIONS="$BUILD_NODE_OPTIONS" VITE_API_URL="${API_BASE}" npm run build --workspace=@ubm/admin-web --ignore-scripts
echo "==> Build employee-web..."
NODE_OPTIONS="$BUILD_NODE_OPTIONS" VITE_API_URL="${API_BASE}" npm run build --workspace=@ubm/employee-web --ignore-scripts
echo "==> Build violation-web..."
NODE_OPTIONS="$BUILD_NODE_OPTIONS" VITE_VIOLATION_API_URL="${API_BASE}" npm run build --workspace=@ubm/violation-web --ignore-scripts


echo "==> 3. Publish static cho Nginx"
sudo mkdir -p /opt/ubm/admin-web /opt/ubm/employee-web /opt/ubm/violation-web
sudo rm -rf /opt/ubm/admin-web/* /opt/ubm/employee-web/* /opt/ubm/violation-web/*
sudo cp -r apps/admin-web/dist/* /opt/ubm/admin-web/
sudo cp -r apps/employee-web/dist/* /opt/ubm/employee-web/
sudo cp -r apps/violation-web/dist/* /opt/ubm/violation-web/

echo "==> 4. Chuan bi backend (Docker)"
test -f apps/backend/.env || { echo "THIEU apps/backend/.env (copy tu deploy/vps/.env.vps.example)"; exit 1; }
# Tu dong chuan hoa GOOGLE_SERVICE_ACCOUNT_JSON ve 1 dong tranh loi Docker Compose
if [ -f "deploy/vps/sanitize-env.cjs" ]; then
  node deploy/vps/sanitize-env.cjs || true
fi

echo "==> 4a. Chuan bi volume du lieu ben vung (snapshot + journal)"
mkdir -p data
# Container backend chay user uid 1000; bind mount phai ghi duoc.
sudo chown -R 1000:1000 data 2>/dev/null || chown -R 1000:1000 data 2>/dev/null || true
export GIT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "")

# Build image TRUOC: neu build loi thi container cu van dang chay binh thuong.
# USE_HOST_DIST=1: dùng dist vừa build trên host, Docker chỉ đóng gói.
echo "==> 4b. Build Docker image backend (dung dist da build tren host)"
export USE_HOST_DIST=1
docker compose build backend

# Xoa container cu truoc khi tao moi de tranh loi da gap ngay 20/11:
#   Conflict. The container name "..._ubm-vps-backend-1" is already in use
# (container rename tam con sot lai tu lan recreate bi ngat).
echo "==> 4c. Recreate backend container"
COMPOSE_PROJECT="${COMPOSE_PROJECT_NAME:-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')}"
if [ -n "${COMPOSE_PROJECT:-}" ]; then
  for c in $(docker ps -aq --filter "name=_${COMPOSE_PROJECT}-backend-1" 2>/dev/null || true); do
    docker rm -f "$c" >/dev/null 2>&1 || true
  done
fi
docker compose rm -sf backend >/dev/null 2>&1 \
  || docker rm -f "$(docker compose ps -q backend)" >/dev/null 2>&1 \
  || true
docker compose up -d --remove-orphans

echo "==> 4d. Don dep Docker image cu va build cache de giai phong o cung"
docker image prune -f >/dev/null 2>&1 || true
# Giu 5GB cache (truoc chi 1GB, sat nguong nen de bi xoa layer npm ci/build
# -> lan sau build nguoi +5 phut). O dia VPS con 31GB nen 5GB la an toan.
docker builder prune -f --keep-storage 5GB >/dev/null 2>&1 || true

echo "==> 5. Dam bao Nginx proxy Socket.IO"
if [ -f "deploy/vps/fix-socketio-nginx.sh" ]; then
  sudo bash deploy/vps/fix-socketio-nginx.sh || true
fi

echo "==> 5b. Bat gzip cho Nginx (bundle JS ~1MB -> ~250KB)"
if [ -f "deploy/vps/fix-gzip-nginx.sh" ]; then
  sudo bash deploy/vps/fix-gzip-nginx.sh || true
fi

echo "==> 5c. Dam bao Nginx phuc vu PWA va icon dung chuan"
if [ -f "deploy/vps/fix-pwa-nginx.sh" ]; then
  sudo bash deploy/vps/fix-pwa-nginx.sh || true
fi

echo "==> 5d. Redirect link xac nhan phong van cu (/public/...) sang API cong khai"
if [ -f "deploy/vps/fix-rsvp-nginx.sh" ]; then
  sudo bash deploy/vps/fix-rsvp-nginx.sh || true
fi

echo "==> 5e. Dam bao Nginx phuc vu cong xu ly vi pham tai /violations/"
if [ -f "deploy/vps/fix-violations-nginx.sh" ]; then
  sudo bash deploy/vps/fix-violations-nginx.sh || true
fi

echo "==> 6. Kiem tra suc khoe (cho backend san sang)..."
READY=0
for i in $(seq 1 15); do
  if curl -fsS http://localhost:4005/health >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done

if [ "$READY" -eq 1 ]; then
  # Không pipe curl vào head: pipefail sẽ báo exit 23 (SIGPIPE) dù deploy OK.
  HEALTH_JSON=$(curl -fsS http://localhost:4005/health || true)
  printf '%s\n' "${HEALTH_JSON:0:300}"
else
  echo "[CANH BAO] Backend chua phan hoi sau 30s. Xem log chi tiet ben duoi:"
  docker compose logs --tail 30 backend || true
fi
echo "XONG:"
echo "  NV:        https://umbomilk-nhansu-diemdanh.duckdns.org/"
echo "  Admin:     https://umbomilk-nhansu-diemdanh.duckdns.org/admin/"
echo "  Vi pham:   https://umbomilk-nhansu-diemdanh.duckdns.org/violations/"
echo "  API:       https://umbomilk-nhansu-diemdanh.duckdns.org/api/health"
