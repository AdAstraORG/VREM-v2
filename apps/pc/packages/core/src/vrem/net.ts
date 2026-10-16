import { inTauri } from "@/lib/env";

/**
 * Where VREM-NET lives.
 *
 * Every URL TREM-Lite knew came from `lib/endpoints.ts` — ExpTech's
 * DNS-balanced names, routed to a healthy regional node by the Rust proxy
 * (`apps/desktop/src-tauri/src/endpoints.rs`) on desktop, or by
 * `lib/http/regions.ts` on the web. VREM-NET is not an ExpTech service: it has
 * no regional nodes and must not be routed as one. Its origin therefore lives
 * here, in the adapter, and nothing under `lib/` learns about it.
 *
 * **The proxy needs no change, and that is verified rather than assumed.**
 * `http_proxy.rs:221` calls `at(url, None)` for a host absent from the ExpTech
 * table, and that function returns the URL unchanged; `upstream` then falls
 * back to the URL's own host. `tauri.conf.json`'s `security.csp` is `null`, so
 * there is no `connect-src` list to extend either. A VREM-NET origin passes
 * through untouched, which is why this lane is TypeScript-only.
 */

/**
 * The NET's own default port — `net/src/index.ts`: `VREM_NET_PORT ?? 8787`.
 * Loopback by default, which is what a developer running `bun run dev` in
 * `net/` gets on the same machine.
 */
/**
 * Desktop (Tauri) fetches are native and boundless, so it names the NET
 * outright. A browser tab cannot: the NET sets no CORS headers on purpose --
 * clients are same-origin behind a reverse proxy -- so the web shell targets
 * its OWN origin and lets the server in front of it route NET paths. Vite's
 * dev proxy does that locally (apps/web/vite.config.ts); production does it
 * with the real reverse proxy. Same rule as upstream's other services. */
const DEFAULT_ORIGIN = inTauri ? "http://127.0.0.1:8787" : "";

/**
 * The NET origin.
 *
 * Overridable **before boot** by setting `globalThis.VREM_NET_ORIGIN` — a LAN
 * node, a staging server, a tunnel. The override is read on every call so a
 * runtime configuration surface can set it without a rebuild; the default is
 * the loopback NET.
 */
export function netOrigin(): string {
  const override = (globalThis as { VREM_NET_ORIGIN?: unknown }).VREM_NET_ORIGIN;
  if (typeof override === "string" && override.trim()) return override.trim().replace(/\/+$/, "");
  return DEFAULT_ORIGIN;
}

/** A NET path, joined to the current origin. */
export function netUrl(path: string): string {
  return `${netOrigin()}${path.startsWith("/") ? path : `/${path}`}`;
}
