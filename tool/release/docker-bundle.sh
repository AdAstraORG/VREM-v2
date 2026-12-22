#!/usr/bin/env bash
# Build the self-contained Docker installer bundle attached to releases.
#   tool/release/docker-bundle.sh <version-or-tag> [outdir]
# Produces <outdir>/vrem-docker-<tag>.tar.gz and its .sha256.
set -euo pipefail
cd "$(dirname "$0")/../.." || exit 1

TAG="${1:?usage: docker-bundle.sh <tag> [outdir]}"
OUT="${2:-dist}"
SAFE_TAG="$(printf '%s' "$TAG" | tr '/' '-')"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
PKG="$STAGE/vrem-docker-$SAFE_TAG"
mkdir -p "$PKG" "$OUT"

cp docker-compose.yml "$PKG/docker-compose.yml"
cp docker/install.sh "$PKG/install.sh"
cp docker/.env.example "$PKG/.env.example"
chmod +x "$PKG/install.sh"
cat > "$PKG/README.txt" <<EOF
VREM server + PWA — Docker bundle $TAG
======================================

Requirements: Docker Engine / Docker Desktop with the compose plugin.

Quick start (Linux / macOS / WSL):
  ./install.sh

Or manually:
  cp .env.example .env
  docker compose pull
  docker compose up -d

Then open:
  http://localhost:8787/            PWA (installable from the browser)
  http://localhost:8787/health      server + source health
  http://localhost:8787/stream      SSE live stream
  POST http://localhost:8787/eew/estimate   native single-station EEW

Image: ghcr.io/xdfkenny/vrem-server:$TAG (also :latest)
Data: feeds, node registry and region config live inside the image under /app.
Mount your own config with:  - ./config:/app/config:ro

This is an early-warning research/community service: it is not an official
FUNVISIS / Protección Civil alert. Follow official instructions.
EOF

tar -czf "$OUT/vrem-docker-$SAFE_TAG.tar.gz" -C "$STAGE" "vrem-docker-$SAFE_TAG"
( cd "$OUT" && shasum -a 256 "vrem-docker-$SAFE_TAG.tar.gz" 2>/dev/null || sha256sum "vrem-docker-$SAFE_TAG.tar.gz" ) \
  > "$OUT/vrem-docker-$SAFE_TAG.tar.gz.sha256"
echo "$OUT/vrem-docker-$SAFE_TAG.tar.gz"
