/**
 * Routing — what remains of the regional router.
 *
 * The router existed for one reason: every ExpTech service was published
 * under a DNS-balanced name with a pool of regional nodes behind it, and a
 * client had to pick a healthy region per request or inherit the "phantom
 * drift" between two regions' data. VREM has one NET, and the client speaks
 * to it same-origin (`@/vrem/net`); the basemap is a public CDN with no pool
 * behind it. There is nothing left to route, so `route()` passes every URL
 * through untouched and never reports a target — the web backend's retry
 * ladder degrades to "no alternative", which for a single same-origin server
 * is the truth.
 *
 * The export surface is kept (route / alternative / report / Route) so the
 * HTTP backend reads exactly as it did; the machinery — pools, probes,
 * failover, smoothing — died with the services it routed.
 */

export interface Target {
  /** Always null: there is no pool behind any host this client names. */
  readonly pool: null;
  readonly node: number;
}

/** A request's URL as it will be sent, and the node it goes to if routed. */
export interface Route {
  url: string;
  target: Target | null;
}

/** Every URL as-is — a same-origin path or a public CDN, nothing to swap. */
export function route(url: string): Route {
  return { url, target: null };
}

/** Nothing to try again against: the single server IS the route. */
export function alternative(_failed: Route): Route | null {
  return null;
}

/** A request's outcome. With no pool there is nothing to mark unhealthy. */
export function report(_target: Target, _ok: boolean): void {}
