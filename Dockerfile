# syntax=docker/dockerfile:1
# VREM all-in-one image: Rust server + built PWA.
#   docker build -t vrem-server .
#   docker run --rm -p 8787:8787 vrem-server
# The PWA is served at /, the API/SSE on the same origin. No Node/Bun at runtime.

# --- 1. PWA bundle (Bun + Vite) ------------------------------------------------
FROM oven/bun:1-slim AS web
WORKDIR /src
# Copy the workspace and its shared in-repo packages (physics + net types) and
# data/time.json used by physics/countdown.ts (Vite resolves the relative import).
COPY apps/pc ./apps/pc
COPY physics ./physics
COPY net ./net
COPY data ./data
RUN cd apps/pc && bun install --frozen-lockfile && bun run --filter @trem/web build

# --- 2. Rust server -------------------------------------------------------------
FROM rust:1-slim-bookworm AS server-builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config build-essential \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY server/Cargo.toml server/Cargo.lock ./server/
RUN mkdir -p server/src \
    && printf 'fn main() {}\n' > server/src/main.rs \
    && printf '' > server/src/lib.rs \
    && cd server && cargo fetch --locked
COPY server ./server
RUN cd server && cargo build --release --locked && strip target/release/vrem-server

# --- 3. Runtime -----------------------------------------------------------------
FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home --home-dir /app vrem
WORKDIR /app
COPY --from=server-builder /src/server/target/release/vrem-server /usr/local/bin/vrem-server
COPY --from=web /src/apps/pc/apps/web/dist /app/web
COPY config /app/config
COPY data /app/data
COPY LICENSE /app/LICENSE
COPY README.md /app/README.md
RUN chown -R vrem:vrem /app
USER vrem

ENV VREM_ROOT=/app \
    VREM_WEB_DIR=/app/web \
    VREM_NET_HOST=0.0.0.0 \
    VREM_NET_PORT=8787

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8787/health >/dev/null || exit 1

ENTRYPOINT ["vrem-server"]
