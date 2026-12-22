#!/usr/bin/env bash
# VREM Docker installer — one command, everything configured.
#
#   ./install.sh                       # pull ghcr.io/xdfkenny/vrem-server:latest
#   VREM_IMAGE=ghcr.io/xdfkenny/vrem-server:v0.2.0 ./install.sh
#   VREM_PORT=8080 ./install.sh
#   VREM_DIR=/opt/vrem ./install.sh
#
# It writes docker-compose.yml + .env into VREM_DIR, pulls the image and starts
# the stack detached. Re-running upgrades in place with `docker compose up -d`.
set -euo pipefail

IMAGE="${VREM_IMAGE:-ghcr.io/xdfkenny/vrem-server:latest}"
PORT="${VREM_PORT:-8787}"
DIR="${VREM_DIR:-vrem}"

command -v docker >/dev/null 2>&1 || { echo "docker is required: https://docs.docker.com/get-docker/" >&2; exit 1; }

mkdir -p "$DIR"
cd "$DIR"

cat > docker-compose.yml <<'YAML'
services:
  vrem:
    image: ${VREM_IMAGE:-ghcr.io/xdfkenny/vrem-server:latest}
    container_name: vrem
    restart: unless-stopped
    ports:
      - "${VREM_PORT:-8787}:8787"
    environment:
      VREM_ROOT: /app
      VREM_WEB_DIR: /app/web
      VREM_NET_HOST: 0.0.0.0
      VREM_NET_PORT: 8787
      VREM_NO_POLL: ${VREM_NO_POLL:-0}
      VREM_EEW_PGA_LOG10_BIAS: ${VREM_EEW_PGA_LOG10_BIAS:-0}
      VREM_EEW_DISTANCE_SCALE: ${VREM_EEW_DISTANCE_SCALE:-1}
      VREM_EEW_MAG_BIAS: ${VREM_EEW_MAG_BIAS:-0}
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:8787/health"]
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3
    security_opt:
      - no-new-privileges:true
YAML

if [ ! -f .env ]; then
  cat > .env <<EOF
VREM_IMAGE=${IMAGE}
VREM_PORT=${PORT}
VREM_NO_POLL=0
VREM_EEW_PGA_LOG10_BIAS=0
VREM_EEW_DISTANCE_SCALE=1
VREM_EEW_MAG_BIAS=0
EOF
fi

echo "→ pulling ${IMAGE}"
docker pull "$IMAGE"

echo "→ starting VREM on http://localhost:${PORT}"
if docker compose version >/dev/null 2>&1; then
  docker compose up -d
else
  docker-compose up -d
fi

echo "→ waiting for health"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    echo "VREM is up:"
    echo "  PWA       http://localhost:${PORT}/"
    echo "  SSE       http://localhost:${PORT}/stream"
    echo "  EEW API   POST http://localhost:${PORT}/eew/estimate"
    echo "  Health    http://localhost:${PORT}/health"
    exit 0
  fi
  sleep 1
done
echo "container started but health check has not answered yet — run: docker compose logs -f" >&2
exit 1
